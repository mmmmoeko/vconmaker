import { emptyProject, type Project } from '../types'
import { newId } from '../lib/id'
import type { Connection } from '../share/api'
import { closeShared, joinShared, loadConfig, shareCurrent } from '../share/session'
import { useProjectStore } from './projectStore'
import {
  LEGACY_ID,
  lastOpened,
  listSaved,
  loadSaved,
  saveNow,
  switchWorkspace,
  useWorkspace,
  type Slot,
} from './persistence'

/** プロジェクトを作る・開く・閉じる */

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

const newSlot = (): Slot => ({ kind: 'local', id: newId() })

/** 新しいプロジェクトを作って開く。conn があれば、その案件で共有するところまで進める */
export async function createProject(title: string, audio: File | null, conn: Connection | null) {
  await closeShared()
  void switchWorkspace(newSlot(), null, { ...emptyProject(), title })
  const store = useProjectStore.getState()
  if (audio) await store.loadAudioFile(audio)
  if (!conn) return
  try {
    await shareCurrent(conn)
    store.toast('info', `「${conn.name}」で共有しました。招待コードは、右上の「共有中」からコピーできます。`)
  } catch (e) {
    store.toast('error', `プロジェクトは作りましたが、共有できませんでした：${messageOf(e)}。「共有」からやり直せます。`)
  }
}

/** 受け取ったプロジェクトファイルを、新しいプロジェクトとして開く。今の内容は残る */
export async function openImported(project: Project, audio: Blob | null) {
  await closeShared()
  await switchWorkspace(newSlot(), null, project, audio)
}

export async function openSaved(target: Slot) {
  if (target.kind === 'room') {
    const { cases, userName } = loadConfig()
    const found = cases.find((c) => c.id === target.caseId)
    if (!found) throw new Error(`「${target.caseName}」の招待コードで、もう一度参加してください`)
    await joinShared({ ...found, userName }, target.id)
    return
  }
  const { project, audio } = await loadSaved(target)
  if (!project) throw new Error('プロジェクトを読み込めませんでした')
  await closeShared()
  await switchWorkspace(target, null, project, audio)
}

/** 一覧に戻る */
export async function goHome(createNew = false) {
  await closeShared()
  await saveNow()
  void switchWorkspace(null, null)
  if (createNew) useWorkspace.setState({ draft: { audio: null } })
}

let resumed = false

/** 起動時。前回開いていたプロジェクトの続きに戻る。無ければ一覧を出す */
export async function resumeLast() {
  // StrictMode では起動処理が2回呼ばれる
  if (resumed) return
  resumed = true
  try {
    let target = lastOpened()
    if (target === undefined) {
      // 一覧ができる前から使っている人は、そのときの続きを開く
      const { active, cases } = loadConfig()
      const found = cases.find((c) => c.id === active?.caseId)
      if (active && found) {
        target = { kind: 'room', id: active.roomId, caseId: found.id, caseName: found.name }
      } else {
        const saved = await listSaved()
        target = saved.some((e) => e.slot.id === LEGACY_ID) ? { kind: 'local', id: LEGACY_ID } : null
      }
    }
    if (target) {
      // 波形のデコードや通信を待たず、中身が入りしだい画面を出す
      const opening = openSaved(target)
      const stop = useWorkspace.subscribe((s) => {
        if (s.open && !s.ready) useWorkspace.setState({ ready: true })
      })
      await opening.finally(stop)
    }
  } catch (e) {
    useProjectStore.getState().toast('error', `前回のプロジェクトを開けませんでした：${messageOf(e)}`)
  } finally {
    useWorkspace.setState({ ready: true })
  }
}
