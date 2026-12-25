import { openDB, type IDBPDatabase } from 'idb'
import { useEffect } from 'react'
import { create } from 'zustand'
import { emptyProject, type Project } from '../types'
import { normalizeProject } from '../lib/projectFile'
import { resumeLast } from './workspace'
import { openWorkspace, useProjectStore } from './projectStore'

/**
 * 作業中の内容は IndexedDB に自動保存する。
 * localStorage を使わないのは 5MB 上限があり、参考画像を貼ると簡単に破綻するため。
 * 音源 Blob も同じ DB に入れるので、リロードしても音源を選び直さずに続きから作業できる。
 */
const DB_NAME = 'vconmaker'
const STORE = 'state'
const KEY_INDEX = 'projects'

/**
 * プロジェクト1つの保存先。
 * local は自分だけのもの、room は共有中の作品の手元の控え。
 */
export type Slot =
  | { kind: 'local'; id: string }
  | { kind: 'room'; id: string; caseId: string; caseName: string }

/** 一覧に出すための控え。中身を全部読まずに済ませる */
export type SavedEntry = { slot: Slot; title: string; cuts: number; updatedAt: number }

/** 1つしか保存できなかった頃の内容。キーを変えず、そのまま1つのプロジェクトとして扱う */
export const LEGACY_ID = 'default'

const projectKey = (s: Slot) =>
  s.kind === 'room' ? `room:${s.id}` : s.id === LEGACY_ID ? 'project' : `local:${s.id}`
const audioKey = (s: Slot) =>
  s.kind === 'room' ? `room-audio:${s.id}` : s.id === LEGACY_ID ? 'audio' : `local-audio:${s.id}`

type WorkspaceState = {
  /** 起動時に続きを開き終えたか */
  ready: boolean
  /** 開いているプロジェクト。null なら一覧を出す */
  open: Slot | null
  /** 「新しいプロジェクト」の入力中。楽曲を先に落とされたらここに入る */
  draft: { audio: File | null } | null
}
export const useWorkspace = create<WorkspaceState>(() => ({ ready: false, open: null, draft: null }))

let dbPromise: Promise<IDBPDatabase> | null = null

function getDb() {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, 1, {
      upgrade(db) {
        db.createObjectStore(STORE)
      },
    })
  }
  return dbPromise
}

let slot: Slot | null = null
/** 共有中だけ、project と必ず同時に保存する同期の状態 */
let syncState: (() => unknown) | null = null

let saveTimer: number | undefined
/** プロジェクトの切り替え中は、音源が一瞬空になるのを「外した」と誤解して消さない */
let audioSavePaused = false

export function scheduleSave() {
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => void saveNow(), 500)
}

/** 保存する中身は呼んだ瞬間に確定する。直後に別のプロジェクトへ移っても混ざらない */
export async function saveNow(): Promise<void> {
  window.clearTimeout(saveTimer)
  if (!slot) return
  const target = slot
  const project = useProjectStore.getState().project
  const value = target.kind === 'room' ? { project, sync: syncState?.() } : project
  const entry: SavedEntry = { slot: target, title: project.title, cuts: project.cuts.length, updatedAt: Date.now() }

  const db = await getDb()
  const tx = db.transaction(STORE, 'readwrite')
  // 中身と一覧は1回の書き込みでそろえる
  void tx.store.put(value, projectKey(target))
  const index = ((await tx.store.get(KEY_INDEX)) ?? []) as SavedEntry[]
  void tx.store.put([entry, ...index.filter((e) => projectKey(e.slot) !== projectKey(target))], KEY_INDEX)
  await tx.done
}

async function saveAudio(blob: Blob | null): Promise<void> {
  if (!slot) return
  const key = audioKey(slot)
  const db = await getDb()
  if (blob) await db.put(STORE, blob, key)
  else await db.delete(STORE, key)
}

/** 今の楽曲を今の保存先にも書く */
export function saveCurrentAudio(): Promise<void> {
  return saveAudio(useProjectStore.getState().audioBlob)
}

export async function listSaved(): Promise<SavedEntry[]> {
  try {
    const db = await getDb()
    const index = ((await db.get(STORE, KEY_INDEX)) ?? []) as SavedEntry[]
    const legacy: Slot = { kind: 'local', id: LEGACY_ID }
    if (!index.some((e) => projectKey(e.slot) === projectKey(legacy))) {
      const { project, audio } = await loadSaved(legacy)
      if (project && (project.cuts.length > 0 || audio)) {
        index.push({ slot: legacy, title: project.title, cuts: project.cuts.length, updatedAt: 0 })
      }
    }
    return index.sort((a, b) => b.updatedAt - a.updatedAt)
  } catch {
    return []
  }
}

/** 手元の保存を消す。共有中の作品なら、消えるのは手元の控えだけ */
export async function deleteSaved(target: Slot): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(STORE, 'readwrite')
  void tx.store.delete(projectKey(target))
  void tx.store.delete(audioKey(target))
  if (target.kind === 'room') {
    void tx.store.delete(IDBKeyRange.bound(imageKey(target.id, ''), imageKey(target.id, '\uffff')))
  }
  const index = ((await tx.store.get(KEY_INDEX)) ?? []) as SavedEntry[]
  void tx.store.put(index.filter((e) => projectKey(e.slot) !== projectKey(target)), KEY_INDEX)
  await tx.done
}

const imageKey = (roomId: string, hash: string) => `room-image:${roomId}:${hash}`

/** 共有で受け取った画像の控え。次に開いたとき受信し直さずに済む */
export async function loadRoomImage(roomId: string, hash: string): Promise<string | undefined> {
  return (await getDb()).get(STORE, imageKey(roomId, hash)) as Promise<string | undefined>
}

export async function saveRoomImage(roomId: string, hash: string, dataUrl: string): Promise<void> {
  await (await getDb()).put(STORE, dataUrl, imageKey(roomId, hash))
}

export type Saved = { project: Project | null; audio: Blob | null; sync: unknown }

export async function loadSaved(from: Slot): Promise<Saved> {
  try {
    const db = await getDb()
    const [saved, audio] = await Promise.all([
      db.get(STORE, projectKey(from)) as Promise<unknown>,
      db.get(STORE, audioKey(from)) as Promise<Blob | undefined>,
    ])
    let project: Project | null = null
    let sync: unknown = null
    try {
      // 古い形で保存されていても、ここで今の形に移してから使う
      if (saved && from.kind === 'room') {
        const record = saved as { project: unknown; sync: unknown }
        project = normalizeProject(record.project)
        sync = record.sync
      } else if (saved) {
        project = normalizeProject(saved)
      }
    } catch {
      project = null
    }
    return { project, audio: audio ?? null, sync }
  } catch {
    // プライベートブラウジング等で IndexedDB が使えない場合も動作は続ける
    return { project: null, audio: null, sync: null }
  }
}

const OPEN_KEY = 'vconmaker-open'

/** 前回開いていたプロジェクト。undefined は、この控えができる前から使っている場合 */
export function lastOpened(): Slot | null | undefined {
  const raw = localStorage.getItem(OPEN_KEY)
  if (raw === null) return undefined
  try {
    return JSON.parse(raw) as Slot | null
  } catch {
    return null
  }
}

/** 保存先だけを切り替える。今の内容は元の保存先に書き終えてから移る */
export function switchSlot(next: Slot | null, getSync: (() => unknown) | null) {
  void saveNow()
  slot = next
  syncState = getSync
  localStorage.setItem(OPEN_KEY, JSON.stringify(next))
  useWorkspace.setState({ open: next, draft: null })
}

/** 保存先と画面の中身をまとめて切り替える。null なら一覧に戻る */
export function switchWorkspace(
  next: Slot | null,
  getSync: (() => unknown) | null,
  project: Project = emptyProject(),
  audio: Blob | null = null,
): Promise<void> {
  switchSlot(next, getSync)
  audioSavePaused = true
  // 中身の差し替えは同期的に終わる。残るのは波形のデコードだけ
  const done = openWorkspace(project, audio)
  audioSavePaused = false
  scheduleSave()
  return done
}

/** 起動時の復元と、以降の自動保存をまとめて仕掛ける */
export function usePersistence() {
  useEffect(() => {
    useProjectStore.getState().markHydrated()
    const unsubscribe = useProjectStore.subscribe((state, prev) => {
      // プロジェクト本体：500ms デバウンスで保存
      if (state.project !== prev.project) scheduleSave()
      // 音源：Blob のコピーは重いので、差し替わったときだけ保存
      if (state.audioBlob !== prev.audioBlob && !audioSavePaused) void saveAudio(state.audioBlob)
    })
    void resumeLast()
    return unsubscribe
  }, [])
}
