import { create } from 'zustand'
import { emptyProject, type Cut } from '../types'
import { clearHistory, setProjectOutsideHistory, useProjectStore } from '../store/projectStore'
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
import { createImageSync, type ImageSync } from './images'
import { diff, initialBase, merge, snapshot, type Base, type Sent } from './merge'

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
}

const IDLE = { error: null, members: [], sending: 0, receiving: 0, imageError: null }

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
  return { id, conn, base, rev, busy: false, again: false, removed: new Map(), images, canShareImages: false }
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
    stop()
    void switchWorkspace(slotOf(conn, id), syncStateOf(r), project)
    start(r)
    useShareStore.setState({ status: 'synced', members: res.members })
    void moveImages(r)
  }
  const { audioName } = room?.base.meta ?? {}
  if (audioName && !useProjectStore.getState().project.audio) {
    useProjectStore.getState().toast('info', `楽曲は共有されません。「${audioName}」を手元から読み込んでください。`)
  }
}

/** 閉じる前に、送れていない編集を送る。つながらなければ待たない（手元に残り、次に開いたとき送られる） */
async function flushBeforeClose() {
  const r = room
  if (!r) return
  const pending = () => diff(useProjectStore.getState().project, r.base, r.images.ref).length > 0
  const imagesLeft = r.canShareImages && useShareStore.getState().sending > 0
  if (!pending() && !imagesLeft) return
  const drain = async () => {
    if (imagesLeft) await r.images.upload().catch(() => {})
    await syncNow()
  }
  // 画像は時間がかかるので長めに待つ
  await Promise.race([drain(), new Promise((resolve) => window.setTimeout(resolve, imagesLeft ? 20_000 : 5000))])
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
  const changes = diff(project, r.base, r.images.ref)
  if (changes.length) useShareStore.setState({ status: 'syncing' })
  try {
    const res = await syncProject(r.conn, r.id, r.rev, changes, selectedId)
    if (room !== r) return // 待っているあいだに共有から抜けた
    receive(r, sent, res)
    void moveImages(r)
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
  r.base = merged.base
  r.rev = res.rev
  if (merged.project !== now) {
    applyingRemote = true
    setProjectOutsideHistory(merged.project)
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
  const index = cuts.findIndex((cut) => cut.id === c.id)
  const where = index >= 0 ? `カット ${index + 1} の${label}` : label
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

  const audio = state.project.audio
  const expected = room.base.meta.audioDuration
  if (audio && audio !== prev.project.audio && expected !== null && Math.abs(audio.duration - expected) > 0.5) {
    state.toast(
      'warn',
      `読み込んだ楽曲（${audio.duration.toFixed(1)}秒）が、共有を始めた人の曲（${expected.toFixed(1)}秒）と違います。別のテイクかもしれません。`,
    )
  }
})

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void syncNow()
})
