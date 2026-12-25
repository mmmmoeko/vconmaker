import { DEFAULT_BG_COLOR, DEFAULT_TEXT_COLOR, newCut, type Cut, type Project } from '../types'
import { isColor, toColor, toFps } from '../lib/projectFile'

/**
 * 共有の差分計算と取り込み。通信も画面も知らない純粋な関数だけを置く。
 *
 * base は「サーバーの最後に知っている内容」。手元と base の差が、まだ送っていない編集になる。
 * 画像（bgImage / refs）は共有の対象外で、常に手元のものを残す。
 */
export const META_ID = '__meta__'

const CUT_FIELDS = ['start', 'text', 'note', 'bgColor', 'textColor'] as const
type CutField = (typeof CUT_FIELDS)[number]
export type SharedCut = Pick<Cut, CutField>

export type SharedMeta = {
  title: string
  fps: number
  /** 楽曲そのものは共有しない。同じ曲を読み込んだか照合するための控え */
  audioName: string | null
  audioDuration: number | null
}

export type Base = { meta: SharedMeta; cuts: Record<string, SharedCut> }

export type Change =
  | { id: string; op: 'put' | 'patch'; fields: Record<string, unknown> }
  | { id: string; op: 'delete' }

export type RemoteRow = { id: string; deleted?: boolean; fields?: Record<string, unknown> }

export function sharedMeta(project: Project, base?: Base): SharedMeta {
  const known = base?.meta.audioName != null
  return {
    title: project.title,
    fps: project.fps,
    // 最初に登録された曲を基準にし続ける。各自が読み込むたびに入れ替わると照合にならない
    audioName: known ? base.meta.audioName : (project.audio?.fileName ?? null),
    audioDuration: known ? base.meta.audioDuration : (project.audio?.duration ?? null),
  }
}

/** 色コードを打っている途中（#ff など）は、まだ送らない */
function sendable(field: CutField, value: unknown): boolean {
  return field === 'bgColor' || field === 'textColor' ? isColor(value) : true
}

export function diff(project: Project, base: Base): Change[] {
  const changes: Change[] = []

  const meta = sharedMeta(project, base)
  const metaPatch: Record<string, unknown> = {}
  for (const f of Object.keys(meta) as (keyof SharedMeta)[]) {
    if (meta[f] !== base.meta[f]) metaPatch[f] = meta[f]
  }
  if (Object.keys(metaPatch).length) changes.push({ id: META_ID, op: 'patch', fields: metaPatch })

  const alive = new Set<string>()
  for (const cut of project.cuts) {
    alive.add(cut.id)
    const known = base.cuts[cut.id]
    const fields: Record<string, unknown> = {}
    for (const f of CUT_FIELDS) {
      if ((!known || cut[f] !== known[f]) && sendable(f, cut[f])) fields[f] = cut[f]
    }
    if (!known) changes.push({ id: cut.id, op: 'put', fields })
    else if (Object.keys(fields).length) changes.push({ id: cut.id, op: 'patch', fields })
  }
  for (const id of Object.keys(base.cuts)) {
    if (!alive.has(id)) changes.push({ id, op: 'delete' })
  }
  return changes
}

function readCut(fields: Record<string, unknown>): SharedCut {
  const start = Number(fields.start)
  return {
    start: Number.isFinite(start) ? Math.max(0, start) : 0,
    text: typeof fields.text === 'string' ? fields.text : '',
    note: typeof fields.note === 'string' ? fields.note : '',
    bgColor: toColor(fields.bgColor, DEFAULT_BG_COLOR),
    textColor: toColor(fields.textColor, DEFAULT_TEXT_COLOR),
  }
}

function readMeta(fields: Record<string, unknown>): SharedMeta {
  const duration = fields.audioDuration
  return {
    title: typeof fields.title === 'string' ? fields.title : 'untitled',
    fps: toFps(fields.fps),
    audioName: typeof fields.audioName === 'string' ? fields.audioName : null,
    audioDuration: typeof duration === 'number' ? duration : null,
  }
}

/**
 * サーバーの返事を取り込む。
 * sent は送信した瞬間の手元の内容。そこから手元が変わっていない項目だけを受け取り、
 * 返事を待つあいだに打った文字や動かした ▲ はそのまま残す（次の送信で届く）。
 */
export function merge(
  now: Project,
  sent: Project,
  base: Base,
  rows: RemoteRow[],
  /** 他の人に消されたカット。復活したときに手元の画像を戻すために控える */
  removed: Map<string, Cut>,
): { project: Project; base: Base } {
  const nextBase: Base = { meta: base.meta, cuts: { ...base.cuts } }
  const sentCuts = new Map(sent.cuts.map((c) => [c.id, c]))
  const cuts = new Map(now.cuts.map((c) => [c.id, c]))
  let { title, fps } = now
  let changed = false

  for (const row of rows) {
    if (row.id === META_ID) {
      if (!row.fields) continue
      const remote = readMeta(row.fields)
      if (title === sent.title) title = remote.title
      if (fps === sent.fps) fps = toFps(remote.fps)
      nextBase.meta = remote
      continue
    }

    const mine = cuts.get(row.id)
    const sentCut = sentCuts.get(row.id)

    if (row.deleted) {
      delete nextBase.cuts[row.id]
      if (mine && sentCut) {
        removed.set(row.id, mine)
        cuts.delete(row.id)
        changed = true
      }
      continue
    }

    const remote = readCut(row.fields ?? {})
    const before = base.cuts[row.id]
    nextBase.cuts[row.id] = remote

    if (!mine) {
      // 送ったあとに手元で消したものは戻さない。次の送信で削除として届く
      if (sentCut) continue
      const kept = removed.get(row.id)
      cuts.set(row.id, { ...(kept ?? newCut(row.id, 0)), ...remote })
      changed = true
      continue
    }
    if (!sentCut) continue

    const patch: Partial<SharedCut> = {}
    for (const f of CUT_FIELDS) {
      const heldBack = before && mine[f] !== before[f] && !sendable(f, mine[f])
      if (mine[f] === sentCut[f] && !heldBack && mine[f] !== remote[f]) {
        Object.assign(patch, { [f]: remote[f] })
      }
    }
    if (Object.keys(patch).length) {
      cuts.set(row.id, { ...mine, ...patch })
      changed = true
    }
  }

  if (!changed && title === now.title && fps === now.fps) return { project: now, base: nextBase }
  const nextCuts = changed
    ? [...cuts.values()].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
    : now.cuts
  return { project: { ...now, title, fps, cuts: nextCuts }, base: nextBase }
}

export function initialBase(project: Project): Base {
  return { meta: sharedMeta(project), cuts: {} }
}
