import { create } from 'zustand'
import { emptyProject, type Cut } from '../types'
import { applySharedAudio, clearHistory, setProjectOutsideHistory, useProjectStore } from '../store/projectStore'
import {
  deleteSaved,
  loadSaved,
  saveCurrentAudio,
  saveNow,
  scheduleSave,
  switchSlot,
  switchWorkspace,
  useWorkspace,
  type Slot,
} from '../store/persistence'
import { createProject, syncProject, type Case, type Conflict, type Connection, type Member, type SyncResult } from './api'
import { downloadAudio, uploadAudio } from './audio'
import { createImageSync, type ImageSync } from './images'
import { diff, initialBase, merge, parseSwitchRow, snapshot, type Base, type OutgoingAudio, type Sent } from './merge'

/** 編集が止まってから送るまで */
const FLUSH_MS = 1500
/** 何もなくても受け取りに行く間隔 */
const POLL_MS = 10_000

type ShareState = {
  roomId: string | null
  status: 'syncing' | 'synced' | 'error'
  error: string | null
  /** 自分以外で、いま開いている人 */
  members: Member[]
  /** 送受信の途中の画像の枚数 */
  sending: number
  receiving: number
  /** 画像だけがうまくいっていないときの理由 */
  imageError: string | null
  /** 楽曲の送受信の進み具合 */
  audio: { direction: 'sending' | 'receiving'; done: number; total: number } | null
  audioError: string | null
}

const IDLE = { error: null, members: [], sending: 0, receiving: 0, imageError: null, audio: null, audioError: null }

export const useShareStore = create<ShareState>(() => ({
  roomId: null,
  status: 'synced',
  ...IDLE,
}))

type Room = {
  id: string
  conn: Connection
  base: Base
  rev: number
  busy: boolean
  again: boolean
  removed: Map<string, Cut>
  images: ImageSync
  /** 機関部分が画像の共有に対応しているか。最初の返事で分かる */
  canShareImages: boolean
  canShareAudio: boolean
  /** 送り終えて、全員の曲になるのを待っている楽曲 */
  outgoing: (OutgoingAudio & { blob: Blob }) | null
  movingAudio: Promise<void> | null
  /** 再生できなかった曲。何度も受信し直さない */
  brokenAudio: string | null
}

let room: Room | null = null
let flushTimer: number | undefined
let pollTimer: number | undefined
let applyingRemote = false

// ── 接続先の控え ─────────────────────────────────────────

const CONFIG_KEY = 'vconmaker-cases'
type Config = {
  userName: string
  /** 参加している案件 */
  cases: Case[]
  /** 代表が設置した機関部分の URL */
  adminUrl: string
  /** 代表用の合言葉。代表が「覚えておく」を選んだときだけ、そのブラウザに残す */
  adminToken: string
  /** 旧版の控え。プロジェクト一覧ができる前に、開いたままだった作品 */
  active: { caseId: string; roomId: string } | null
}

export function loadConfig(): Config {
  let c: Partial<Config> = {}
  try {
    c = (JSON.parse(localStorage.getItem(CONFIG_KEY) ?? '{}') ?? {}) as Partial<Config>
  } catch {
    // 壊れていたら未設定として扱う
  }
  return {
    userName: c.userName ?? '',
    cases: Array.isArray(c.cases) ? c.cases : [],
    adminUrl: c.adminUrl ?? '',
    adminToken: c.adminToken ?? '',
    active: c.active ?? null,
  }
}

export function updateConfig(patch: Partial<Config>) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify({ ...loadConfig(), ...patch }))
}

/** 案件を一覧に加える。同じ案件なら新しい招待コードに置き換える */
export function rememberCase(c: Case): Case[] {
  const { cases } = loadConfig()
  const next = cases.some((x) => x.id === c.id) ? cases.map((x) => (x.id === c.id ? c : x)) : [...cases, c]
  updateConfig({ cases: next })
  return next
}

/** 共有中の案件。共有していなければ null */
export function currentCase(): Case | null {
  if (!room) return null
  const { id, name, url, key } = room.conn
  return { id, name, url, key }
}

// ── 入る・抜ける ─────────────────────────────────────────

function newRoom(id: string, conn: Connection, base: Base, rev: number): Room {
  const images = createImageSync(
    id,
    conn,
    () => (room?.images === images ? useProjectStore.getState().project : null),
    (sending, receiving) => {
      if (room?.images === images) useShareStore.setState({ sending, receiving })
    },
    () => {
      if (room?.images === images) scheduleFlush()
    },
  )
  return {
    id,
    conn,
    base,
    rev,
    busy: false,
    again: false,
    removed: new Map(),
    images,
    canShareImages: false,
    canShareAudio: false,
    outgoing: null,
    movingAudio: null,
    brokenAudio: null,
  }
}

const syncStateOf = (r: Room) => () => ({ base: r.base, rev: r.rev })

function start(r: Room) {
  room = r
  useShareStore.setState({ roomId: r.id, status: 'syncing', ...IDLE })
  window.clearInterval(pollTimer)
  pollTimer = window.setInterval(() => void syncNow(), POLL_MS)
}

function stop() {
  room = null
  window.clearInterval(pollTimer)
  window.clearTimeout(flushTimer)
  useShareStore.setState({ roomId: null, status: 'synced', ...IDLE })
}

const slotOf = (conn: Connection, id: string): Slot => ({ kind: 'room', id, caseId: conn.id, caseName: conn.name })

/** いま開いているプロジェクトを、案件の共有作品に変える */
export async function shareCurrent(conn: Connection) {
  const local = useWorkspace.getState().open
  // 待っているあいだの編集も差分として送られるよう、base は送った時点の内容で作る
  const base = initialBase(useProjectStore.getState().project)
  const id = await createProject(conn, base.meta)
  if (useWorkspace.getState().open !== local) throw new Error('共有の準備中に、別のプロジェクトが開かれました')
  const r = newRoom(id, conn, base, 0)
  switchSlot(slotOf(conn, id), syncStateOf(r))
  clearHistory()
  start(r)
  // 共有作品として保存し終えてから、元の保存を消す。一覧に同じものが2つ並ばないように
  await Promise.all([saveNow(), saveCurrentAudio()])
  if (local?.kind === 'local') await deleteSaved(local)
  await syncNow()
}

/** 共有されている作品を開く。いま開いているものは保存される */
export async function joinShared(conn: Connection, id: string) {
  await flushBeforeClose()
  const saved = await loadSaved(slotOf(conn, id))
  const state = saved.sync as { base: Base; rev: number } | null
  if (saved.project && state?.base) {
    // 前に開いたことがある。送れていない編集があれば続きから送る
    const r = newRoom(id, conn, state.base, state.rev)
    await r.images.recognize(saved.project, state.base)
    stop()
    const ready = switchWorkspace(slotOf(conn, id), syncStateOf(r), saved.project, saved.audio)
    start(r)
    void moveImages(r)
    await Promise.all([ready, syncNow()])
  } else {
    // 初めて。先に中身を受け取り、失敗したら何も切り替えない
    const empty = emptyProject()
    const res = await syncProject(conn, id, 0, [], null)
    const { project, base } = merge(
      empty,
      { project: empty, held: new Set() },
      initialBase(empty),
      res.rows,
      new Map(),
      () => undefined,
    )
    const r = newRoom(id, conn, base, res.rev)
    r.canShareImages = res.images === true
    r.canShareAudio = res.audio === true
    stop()
    void switchWorkspace(slotOf(conn, id), syncStateOf(r), project)
    start(r)
    useShareStore.setState({ status: 'synced', members: res.members })
    void moveImages(r)
    void moveAudio(r)
  }
  const { audioName } = room?.base.meta ?? {}
  if (audioName && !room?.canShareAudio && !useProjectStore.getState().project.audio) {
    useProjectStore.getState().toast('info', `楽曲はまだ共有されません。「${audioName}」を手元から読み込んでください。`)
  }
}

/** 閉じる前に、送れていない編集を送る。つながらなければ待たない（手元に残り、次に開いたとき送られる） */
async function flushBeforeClose() {
  const r = room
  if (!r) return
  const pending = () => diff(useProjectStore.getState().project, r.base, r.images.ref, outgoingOf(r)).length > 0
  const { sending, audio } = useShareStore.getState()
  const filesLeft = (r.canShareImages && sending > 0) || audio?.direction === 'sending'
  if (!pending() && !filesLeft) return
  const drain = async () => {
    if (filesLeft) await Promise.all([r.images.upload().catch(() => {}), r.movingAudio])
    await syncNow()
  }
  // 画像と楽曲は時間がかかるので長めに待つ。間に合わなければ、次に開いたとき続きを送る
  await Promise.race([drain(), new Promise((resolve) => window.setTimeout(resolve, filesLeft ? 20_000 : 5000))])
}

/** 別のプロジェクトへ移る前に、共有の送受信を終える */
export async function closeShared() {
  if (!room) return
  await flushBeforeClose()
  await saveNow()
  stop()
}

// ── 同期 ───────────────────────────────────────────────

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export async function syncNow(): Promise<void> {
  const r = room
  if (!r) return
  if (r.busy) {
    r.again = true
    return
  }
  window.clearTimeout(flushTimer)
  r.busy = true
  const { project, selectedId } = useProjectStore.getState()
  const sent = snapshot(project, r.images.ref)
  const changes = diff(project, r.base, r.images.ref, outgoingOf(r))
  if (changes.length) useShareStore.setState({ status: 'syncing' })
  try {
    const res = await syncProject(r.conn, r.id, r.rev, changes, selectedId)
    if (room !== r) return // 待っているあいだに共有から抜けた
    receive(r, sent, res)
    void moveImages(r)
    void moveAudio(r)
  } catch (e) {
    // 手元の編集は base との差として残っているので、次の回でまとめて送り直される
    if (room === r) useShareStore.setState({ status: 'error', error: messageOf(e), members: [] })
  } finally {
    r.busy = false
    if (r.again && room === r) {
      r.again = false
      scheduleFlush()
    }
  }
}

function receive(r: Room, sent: Sent, res: SyncResult) {
  const now = useProjectStore.getState().project
  const merged = merge(now, sent, r.base, res.rows, r.removed, r.images.ref)
  r.canShareImages = res.images === true
  r.canShareAudio = res.audio === true
  r.base = merged.base
  r.rev = res.rev
  let { project } = merged
  if (r.outgoing && r.outgoing.audioKey === r.base.meta.audioKey) {
    // 送った曲が全員の曲になった
    if (project.audio && r.outgoing.blob === useProjectStore.getState().audioBlob) {
      project = { ...project, audio: { ...project.audio, key: r.outgoing.audioKey ?? undefined } }
    }
    r.outgoing = null
  }
  if (project !== now) {
    applyingRemote = true
    setProjectOutsideHistory(project)
    applyingRemote = false
  }
  if (res.rows.length) scheduleSave()
  useShareStore.setState({ status: 'synced', error: null, members: res.members })
  for (const c of res.conflicts) reportConflict(c)
}

/** 画像本体の送受信。文字の同期を待たせないよう、別に進める */
async function moveImages(r: Room) {
  const jobs = [r.images.download()]
  if (r.canShareImages) jobs.push(r.images.upload())
  const results = await Promise.allSettled(jobs)
  if (room !== r) return
  const failed = results.find((x) => x.status === 'rejected')
  useShareStore.setState({ imageError: failed ? messageOf(failed.reason) : null })
}

function outgoingOf(r: Room): OutgoingAudio | null {
  if (!r.outgoing) return null
  const { audioName, audioDuration, audioKey } = r.outgoing
  return { audioName, audioDuration, audioKey }
}

/** 手元の楽曲と全員の楽曲をそろえる。失敗しても、次の同期のときにやり直す */
function moveAudio(r: Room): Promise<void> {
  r.movingAudio ??= matchAudio(r)
    .then(
      () => null,
      (e: unknown) => messageOf(e),
    )
    .then((audioError) => {
      r.movingAudio = null
      if (room === r) useShareStore.setState({ audio: null, audioError })
    })
  return r.movingAudio
}

async function matchAudio(r: Room) {
  while (room === r && r.canShareAudio) {
    const { project, audioBlob, audioLoading } = useProjectStore.getState()
    // 読み込み終わると、楽曲の変化としてもう一度呼ばれる
    if (audioLoading) return
    const { audioKey, audioName } = r.base.meta
    const local = project.audio
    const progress = (direction: 'sending' | 'receiving') => (done: number, total: number) => {
      if (room === r) useShareStore.setState({ audio: { direction, done, total } })
    }

    if (audioBlob && local && (local.key === '' || !audioKey)) {
      if (r.outgoing?.blob === audioBlob) return
      const key = await uploadAudio(r.conn, audioBlob, progress('sending'))
      // 送っているあいだに別の曲に替えられたら、そちらを送り直す
      if (useProjectStore.getState().audioBlob !== audioBlob) continue
      r.outgoing = { blob: audioBlob, audioKey: key, audioName: local.fileName, audioDuration: local.duration }
      scheduleFlush()
      return
    }

    if (!audioKey || audioKey === r.brokenAudio || (audioBlob && local?.key === audioKey)) return
    const blob = await downloadAudio(r.conn, audioKey, progress('receiving'))
    if (room !== r) return
    const now = useProjectStore.getState()
    // 受け取っているあいだに、手元か相手側で曲が替わった
    if (now.audioLoading || now.audioBlob !== audioBlob || r.base.meta.audioKey !== audioKey) continue
    if (!(await applySharedAudio(blob, audioName ?? '楽曲', audioKey))) {
      r.brokenAudio = audioKey
      return
    }
    if (audioBlob && local?.key) useProjectStore.getState().toast('info', `楽曲が「${audioName}」に替わりました`)
  }
}

/** いま楽曲を読み込むと、他の人の曲も替わるか */
export function replacesSharedAudio(): boolean {
  return room !== null && room.canShareAudio && Boolean(room.base.meta.audioKey)
}

/** 機関部分が古く、楽曲を共有できない */
export function audioUnsupported(): boolean {
  return room !== null && !room.canShareAudio && useShareStore.getState().status === 'synced'
}

/** 機関部分が古く、手元の画像を共有できない */
export function imagesUnsupported(): boolean {
  return room !== null && !room.canShareImages && useShareStore.getState().status === 'synced'
}

const FIELD_LABELS: Record<string, string> = {
  title: 'PROJECT 名',
  fps: 'fps',
  start: 'タイムコード',
  text: 'メイン文字',
  note: 'メモ文字',
  bgColor: '背景色',
  textColor: '文字色',
  bgImage: '背景画像',
  refs: 'reference',
}

function reportConflict(c: Conflict) {
  const label = FIELD_LABELS[c.field]
  if (!label) return
  const { cuts } = useProjectStore.getState().project
  const inner = parseSwitchRow(c.id)
  const index = cuts.findIndex((cut) => cut.id === (inner?.cutId ?? c.id))
  const where = index >= 0 ? `カット ${index + 1} の${inner ? '切り替えの' : ''}${label}` : label
  const was = ['start', 'bgImage', 'refs'].includes(c.field) ? '' : `（相手の内容：${String(c.was).slice(0, 80) || '空欄'}）`
  useProjectStore
    .getState()
    .toast('warn', `${where}が ${c.by || '他の人'} さんの編集と重なり、あなたの内容を残しました${was}`)
}

function scheduleFlush() {
  window.clearTimeout(flushTimer)
  flushTimer = window.setTimeout(() => void syncNow(), FLUSH_MS)
}

useProjectStore.subscribe((state, prev) => {
  if (!room || applyingRemote) return
  if (state.project !== prev.project || state.selectedId !== prev.selectedId) scheduleFlush()
  if (state.project.cuts !== prev.project.cuts && room.canShareImages) void moveImages(room)
  if (state.audioBlob !== prev.audioBlob) void moveAudio(room)
  if (room.canShareAudio) return

  const audio = state.project.audio
  const expected = room.base.meta.audioDuration
  if (audio && audio !== prev.project.audio && expected !== null && Math.abs(audio.duration - expected) > 0.5) {
    state.toast(
      'warn',
      `読み込んだ楽曲（${audio.duration.toFixed(1)}秒）が、共有を始めた人の曲（${expected.toFixed(1)}秒）と違います。別のテイクかもしれません。`,
    )
  }
})

// 送っている途中でタブを閉じると、相手には届かない（次に開いたとき送り直される）
window.addEventListener('beforeunload', (e) => {
  const { sending, audio } = useShareStore.getState()
  if (sending > 0 || audio?.direction === 'sending') e.preventDefault()
})

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void syncNow()
})
