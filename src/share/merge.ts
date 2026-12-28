import { DEFAULT_BG_COLOR, DEFAULT_TEXT_COLOR, MAX_REFS, newCut, type Cut, type Project, type Switch, type SwitchKind } from '../types'
import { isColor, toColor, toFps } from '../lib/projectFile'
import { isHash, toSharedSrc } from '../lib/sharedImages'
import { pickContent, sortSwitches } from '../lib/switches'

/**
 * 共有の差分計算と取り込み。通信も画面も知らない純粋な関数だけを置く。
 *
 * base は「サーバーの最後に知っている内容」。手元と base の差が、まだ送っていない編集になる。
 * 画像は中身でなく「目印」（中身から作った文字列）を共有する。目印を送るのは、画像本体を送り終えてから。
 */
export const META_ID = '__meta__'

const CUT_FIELDS = ['start', 'text', 'note', 'bgColor', 'textColor', 'bgImage', 'refs'] as const
type CutField = (typeof CUT_FIELDS)[number]
export type SharedCut = {
  start: number
  text: string
  note: string
  bgColor: string
  textColor: string
  /** 画像の目印。無ければ空 */
  bgImage: string
  /** [目印, 説明][] の JSON */
  refs: string
}

/** 画像の目印を返す。まだ本体を送り終えていなければ undefined */
export type ImageRef = (src: string) => string | undefined

/** 送信した瞬間の手元の内容 */
export type Sent = { project: Project; held: Set<string> }

export type SharedMeta = {
  title: string
  fps: number
  audioName: string | null
  audioDuration: number | null
  /** 楽曲本体の目印（audio.ts）。まだ誰も送っていなければ null */
  audioKey: string | null
}

/** 本体を送り終えて、これから全員の曲にするもの */
export type OutgoingAudio = Pick<SharedMeta, 'audioName' | 'audioDuration' | 'audioKey'>

export type Base = { meta: SharedMeta; cuts: Record<string, SharedCut> }

export type Change =
  | { id: string; op: 'put' | 'patch'; fields: Record<string, unknown> }
  | { id: string; op: 'delete' }

export type RemoteRow = { id: string; deleted?: boolean; fields?: Record<string, unknown> }

export function sharedMeta(project: Project, base?: Base, outgoing?: OutgoingAudio | null): SharedMeta {
  const known = base?.meta.audioName != null
  return {
    title: project.title,
    fps: project.fps,
    // 曲が替わるのは、本体を送り終えたとき（outgoing）だけ。それまでは最初に登録された曲を基準にする
    audioName: known ? base.meta.audioName : (project.audio?.fileName ?? null),
    audioDuration: known ? base.meta.audioDuration : (project.audio?.duration ?? null),
    audioKey: base?.meta.audioKey ?? null,
    ...outgoing,
  }
}

// ── カットの中の切り替え ─────────────────────────────────
// 切り替えも、カットと同じ「1行」として送る（start に切り替わる時刻を入れる）。
// 同じカットの別の切り替えを2人が同時に直しても両方残り、サーバー側はカットと区別しなくてよい。
// どのカットの何の切り替えかは、行の名前から分かる。

const switchRowId = (cutId: string, s: Switch) => `~${s.kind}~${s.id}~${cutId}`

export function parseSwitchRow(rowId: string): { kind: SwitchKind; id: string; cutId: string } | null {
  const m = /^~(text|bg|refs|note)~([^~]+)~(.+)$/s.exec(rowId)
  return m && { kind: m[1] as SwitchKind, id: m[2], cutId: m[3] }
}

const NO_REFS: Cut['refs'] = []

/** カットと切り替えを、共有の行と同じ単位に並べる */
function toRows(cuts: Cut[]): Cut[] {
  return cuts.flatMap((cut) => [
    cut,
    ...(cut.switches ?? []).map((s) => ({ ...newCut(switchRowId(cut.id, s), s.at), refs: NO_REFS, ...s.value })),
  ])
}

/** 行から元のカットに組み立てる。変わっていないカットは、手元のものをそのまま返す */
function fromRows(rows: Map<string, Cut>, touched: Set<string>, now: Cut[]): Cut[] {
  const before = new Map(now.map((c) => [c.id, c]))
  const switches = new Map<string, Switch[]>()
  const changed = new Set<string>()
  for (const id of touched) changed.add(parseSwitchRow(id)?.cutId ?? id)
  for (const row of rows.values()) {
    const s = parseSwitchRow(row.id)
    if (!s || !changed.has(s.cutId)) continue
    const list = switches.get(s.cutId) ?? []
    list.push({ id: s.id, at: row.start, kind: s.kind, value: pickContent(row, s.kind) })
    switches.set(s.cutId, list)
  }
  const cuts: Cut[] = []
  for (const row of rows.values()) {
    if (parseSwitchRow(row.id)) continue
    const mine = before.get(row.id)
    if (mine && !changed.has(row.id)) cuts.push(mine)
    else {
      const list = switches.get(row.id)
      cuts.push({ ...row, switches: list && sortSwitches(list) })
    }
  }
  return cuts.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
}

/** 共有する形にする。まだ送れない項目（送信中の画像、打ちかけの色コード）は undefined */
function toShared(cut: Cut, ref: ImageRef): { [K in CutField]: SharedCut[K] | undefined } {
  const refs = cut.refs.map((r) => [ref(r.src), r.caption])
  return {
    start: cut.start,
    text: cut.text,
    note: cut.note,
    bgColor: isColor(cut.bgColor) ? cut.bgColor : undefined,
    textColor: isColor(cut.textColor) ? cut.textColor : undefined,
    bgImage: cut.bgImage ? ref(cut.bgImage) : '',
    refs: refs.some(([hash]) => hash === undefined) ? undefined : JSON.stringify(refs),
  }
}

/** 画像の共有ができる前に保存された base には、画像の項目が無い */
const known = (base: SharedCut): SharedCut => ({ ...base, bgImage: base.bgImage ?? '', refs: base.refs ?? '[]' })

export function snapshot(project: Project, ref: ImageRef): Sent {
  const held = new Set<string>()
  for (const cut of toRows(project.cuts)) {
    const shared = toShared(cut, ref)
    for (const f of CUT_FIELDS) if (shared[f] === undefined) held.add(`${cut.id}:${f}`)
  }
  return { project, held }
}

export function diff(project: Project, base: Base, ref: ImageRef, outgoing?: OutgoingAudio | null): Change[] {
  const changes: Change[] = []

  const meta = sharedMeta(project, base, outgoing)
  const metaPatch: Record<string, unknown> = {}
  for (const f of Object.keys(meta) as (keyof SharedMeta)[]) {
    if (meta[f] !== (base.meta[f] ?? null)) metaPatch[f] = meta[f]
  }
  if (Object.keys(metaPatch).length) changes.push({ id: META_ID, op: 'patch', fields: metaPatch })

  const alive = new Set<string>()
  for (const cut of toRows(project.cuts)) {
    alive.add(cut.id)
    const before = base.cuts[cut.id] && known(base.cuts[cut.id])
    const shared = toShared(cut, ref)
    const fields: Record<string, unknown> = {}
    for (const f of CUT_FIELDS) {
      if (shared[f] !== undefined && shared[f] !== before?.[f]) fields[f] = shared[f]
    }
    if (!before) changes.push({ id: cut.id, op: 'put', fields })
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
    bgImage: typeof fields.bgImage === 'string' && isHash(fields.bgImage) ? fields.bgImage : '',
    refs: JSON.stringify(readRefs(fields.refs)),
  }
}

function readRefs(value: unknown): [string, string][] {
  try {
    const list = JSON.parse(String(value ?? '[]')) as unknown
    if (!Array.isArray(list)) return []
    return list
      .filter((r): r is [string, unknown] => Array.isArray(r) && isHash(r[0]))
      .slice(0, MAX_REFS)
      .map(([hash, caption]) => [hash, typeof caption === 'string' ? caption : ''])
  } catch {
    return []
  }
}

/** 受け取った値を手元の形に戻す。画像は目印のまま持ち、表示するときに本体を探す */
function toLocal(remote: SharedCut, fields: readonly CutField[]): Partial<Cut> {
  const patch: Partial<Cut> = {}
  for (const f of fields) {
    if (f === 'bgImage') patch.bgImage = remote.bgImage ? toSharedSrc(remote.bgImage) : undefined
    else if (f === 'refs') patch.refs = readRefs(remote.refs).map(([h, caption]) => ({ src: toSharedSrc(h), caption }))
    else Object.assign(patch, { [f]: remote[f] })
  }
  return patch
}

function readMeta(fields: Record<string, unknown>): SharedMeta {
  const duration = fields.audioDuration
  return {
    title: typeof fields.title === 'string' ? fields.title : 'untitled',
    fps: toFps(fields.fps),
    audioName: typeof fields.audioName === 'string' ? fields.audioName : null,
    audioDuration: typeof duration === 'number' ? duration : null,
    audioKey: typeof fields.audioKey === 'string' ? fields.audioKey : null,
  }
}

/**
 * サーバーの返事を取り込む。
 * sent は送信した瞬間の手元の内容。そこから手元が変わっていない項目だけを受け取り、
 * 返事を待つあいだに打った文字や動かした ▲ はそのまま残す（次の送信で届く）。
 */
export function merge(
  now: Project,
  { project: sent, held }: Sent,
  base: Base,
  rows: RemoteRow[],
  /** 他の人に消されたカット。復活したときに手元の画像を戻すために控える */
  removed: Map<string, Cut>,
  ref: ImageRef,
): { project: Project; base: Base } {
  const nextBase: Base = { meta: base.meta, cuts: { ...base.cuts } }
  const sentCuts = new Map(toRows(sent.cuts).map((c) => [c.id, c]))
  const cuts = new Map(toRows(now.cuts).map((c) => [c.id, c]))
  let { title, fps } = now
  const touched = new Set<string>()
  const restored: Cut[] = []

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
        touched.add(row.id)
      }
      continue
    }

    const remote = readCut(row.fields ?? {})
    // 画像に対応する前に作られた行には項目が無い。無いことを「画像を外した」と取り違えない
    const present = CUT_FIELDS.filter((f) => row.fields && f in row.fields)
    nextBase.cuts[row.id] = remote

    if (!mine) {
      // 送ったあとに手元で消したものは戻さない。次の送信で削除として届く
      if (sentCut) continue
      const kept = removed.get(row.id)
      if (kept?.switches) restored.push(kept)
      // 控えのうち、まだ送れていない項目（送信中の画像など）は手元のものを残す。次の送信で相手にも届く
      const unsent = kept && toShared(kept, ref)
      const fields = present.filter((f) => !unsent || unsent[f] !== undefined)
      cuts.set(row.id, { ...(kept ?? newCut(row.id, 0)), ...toLocal(remote, fields) })
      touched.add(row.id)
      continue
    }
    if (!sentCut) continue

    const shared = toShared(mine, ref)
    const accept = present.filter(
      (f) => mine[f] === sentCut[f] && !held.has(`${row.id}:${f}`) && shared[f] !== remote[f],
    )
    if (accept.length) {
      cuts.set(row.id, { ...mine, ...toLocal(remote, accept) })
      touched.add(row.id)
    }
  }

  // 復活したカットに、まだ送れていなかった切り替えがあれば戻す。次の送信で相手にも届く
  for (const row of toRows(restored)) {
    if (parseSwitchRow(row.id) && !nextBase.cuts[row.id] && !cuts.has(row.id)) cuts.set(row.id, row)
  }

  if (!touched.size && title === now.title && fps === now.fps) return { project: now, base: nextBase }
  const nextCuts = touched.size ? fromRows(cuts, touched, now.cuts) : now.cuts
  return { project: { ...now, title, fps, cuts: nextCuts }, base: nextBase }
}

export function initialBase(project: Project): Base {
  return { meta: sharedMeta(project), cuts: {} }
}
