import type { Cut, CutContent, Switch, SwitchKind } from '../types'

/**
 * カットの中の「切り替え」。
 *
 * カットは最初の内容を持ち、切り替えは「この時刻からこの項目だけこう変わる」を持つ。
 * 時刻は曲の時刻そのもの。▲ を動かしても、歌詞に合わせた位置がずれないようにするため。
 * その結果カットの外に出たものは、消さずに残して、映像には出さない。
 */
export const SWITCH_KINDS: readonly SwitchKind[] = ['text', 'bg', 'refs', 'note']

export const SWITCH_LABELS: Record<SwitchKind, string> = {
  text: 'メイン文字',
  bg: '背景',
  refs: '参考画像',
  note: 'メモ',
}

/** 一緒に切り替わる項目 */
export const SWITCH_FIELDS: Record<SwitchKind, readonly (keyof CutContent)[]> = {
  text: ['text', 'textColor'],
  bg: ['bgColor', 'bgImage'],
  refs: ['refs'],
  note: ['note'],
}

export function pickContent(from: Partial<CutContent>, kind: SwitchKind): Partial<CutContent> {
  return Object.fromEntries(SWITCH_FIELDS[kind].map((f) => [f, from[f]]))
}

export function sortSwitches(switches: Switch[]): Switch[] {
  return [...switches].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
}

/** カットの頭と同じか前、次のカット以降にあるものは映像に出ない */
export function isInside(cut: Cut, end: number, at: number): boolean {
  return at > cut.start && at < end
}

/** 時刻 t に出ている内容。t はこのカットの範囲内であること */
export function contentAt(cut: Cut, t: number): Cut {
  let now = cut
  for (const s of cut.switches ?? []) {
    if (s.at > cut.start && s.at <= t) now = { ...now, ...pickContent(s.value, s.kind) }
  }
  return now
}

/** 時刻 t に出ている内容が始まった時刻 */
export function phaseStart(cut: Cut, t: number): number {
  let start = cut.start
  for (const s of cut.switches ?? []) if (s.at > start && s.at <= t) start = s.at
  return start
}

export type Segment = { from: number; to: number; switch: Switch | null }

/** 1つの項目が、カットの中でいつからいつまで何を出すか */
export function segments(cut: Cut, end: number, kind: SwitchKind): Segment[] {
  const list = (cut.switches ?? []).filter((s) => s.kind === kind && isInside(cut, end, s.at))
  const points: (Switch | null)[] = [null, ...list]
  return points.map((s, i) => ({ from: s?.at ?? cut.start, to: list[i]?.at ?? end, switch: s }))
}

/** 最初の内容と、すべての切り替えの内容 */
export function allContents(cut: Cut): Partial<CutContent>[] {
  return [cut, ...(cut.switches ?? []).map((s) => s.value)]
}

/** 画像の参照をまとめて置き換える（書き出し・読み込み用） */
export function mapImages(
  content: Partial<CutContent>,
  map: (src: string, name: string) => string | undefined,
): Partial<CutContent> {
  const next = { ...content }
  if (content.bgImage) next.bgImage = map(content.bgImage, 'bg')
  if (content.refs) {
    next.refs = content.refs.flatMap((ref, i) => {
      const src = map(ref.src, `ref${i + 1}`)
      return src ? [{ ...ref, src }] : []
    })
  }
  return next
}
