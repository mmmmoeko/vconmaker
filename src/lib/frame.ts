import { FRAME_HEIGHT, FRAME_WIDTH, type Cut, type Fps, type SwitchKind } from '../types'
import { formatTimecode } from './time'
import { peekImage } from './imageCache'
import { FONT_STACK } from './fonts'
import { allContents } from './switches'

/**
 * Vコン1枚の絵。プレビューも MP4 書き出しもこの関数だけを使うので、
 * 画面で見えているものがそのまま書き出される。
 * 座標はすべて 1920x1080 基準で書き、ctx 側を scale して使う。
 */

export const PAGE_BG = '#c9c9c9'
const PAD = 96

const NUMBER = { x: 48, baseline: 96, size: 68 }
const TIMECODE = { top: 30, height: 54, padX: 18, size: 40 }

const MAIN = { x: PAD, y: 124, w: 1024, h: 576 }
const MEMO = { x: 1160, y: 124, w: FRAME_WIDTH - PAD - 1160, h: 576 }

const REF = { y: 740, w: 402, h: 226, gap: 40 }
const CAPTION = { top: REF.y + REF.h + 24, size: 19, lineHeight: 24, maxLines: 3 }

const SANS = FONT_STACK
const MONO = '"SF Mono", "Menlo", "Consolas", ui-monospace, monospace'

/** 行頭に置きたくない文字（簡易な禁則処理） */
const NO_LINE_START = '、。，．・：；？！ー〜）］｝」』】〉》”’,.:;?!)]}%'
/** 行末に置きたくない文字 */
const NO_LINE_END = '（［｛「『【〈《“‘([{'

/** 文字送りで折り返す。日本語は単語境界がないので1文字ずつ測る */
function wrapLine(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (text === '') return ['']
  const lines: string[] = []
  let line = ''

  for (const char of text) {
    const candidate = line + char
    if (line !== '' && ctx.measureText(candidate).width > maxWidth) {
      // 行頭に来てはいけない文字なら、前の行にぶら下げる
      if (NO_LINE_START.includes(char)) {
        lines.push(candidate)
        line = ''
        continue
      }
      // 行末に来てはいけない文字が直前にあるなら、それごと次の行へ送る
      const last = line[line.length - 1]
      if (NO_LINE_END.includes(last) && line.length > 1) {
        lines.push(line.slice(0, -1))
        line = last + char
        continue
      }
      lines.push(line)
      line = char
    } else {
      line = candidate
    }
  }
  lines.push(line)
  return lines
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  return text.split('\n').flatMap((l) => wrapLine(ctx, l, maxWidth))
}

type Fitted = { size: number; lines: string[]; lineHeight: number }

/**
 * 箱に収まる最大のフォントサイズを探して、その行組みを返す。
 *
 * 書いた人が入れた改行はそのまま行数として尊重したいので、
 * 「折り返しが起きない最大サイズ」をまず探し、それが無理なときだけ折り返しを許す。
 */
function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  box: { w: number; h: number },
  opts: { max: number; min: number; lineHeightRatio: number; weight?: string; respectBreaks?: boolean },
): Fitted {
  const weight = opts.weight ?? '800'
  const explicitLines = text.split('\n').length

  const measure = (size: number): Fitted => {
    ctx.font = `${weight} ${size}px ${SANS}`
    return {
      size,
      lines: wrapText(ctx, text, box.w),
      lineHeight: Math.round(size * opts.lineHeightRatio),
    }
  }

  if (opts.respectBreaks) {
    for (let size = opts.max; size >= opts.min; size -= 1) {
      const fitted = measure(size)
      if (fitted.lines.length === explicitLines && fitted.lines.length * fitted.lineHeight <= box.h) {
        ctx.font = `${weight} ${size}px ${SANS}`
        return fitted
      }
    }
  }

  for (let size = opts.max; size >= opts.min; size -= 1) {
    const fitted = measure(size)
    if (fitted.lines.length * fitted.lineHeight <= box.h) {
      ctx.font = `${weight} ${size}px ${SANS}`
      return fitted
    }
  }

  return measure(opts.min)
}

/** 箱の中に画像を収める（切り取らずに全体を見せる） */
function drawContained(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  w: number,
  h: number,
  box: { x: number; y: number; w: number; h: number },
) {
  if (!w || !h) return
  const scale = Math.min(box.w / w, box.h / h)
  const dw = w * scale
  const dh = h * scale
  ctx.drawImage(img, box.x + (box.w - dw) / 2, box.y + (box.h - dh) / 2, dw, dh)
}

export type FrameInput = {
  cut: Cut | null
  /** 1 始まりの通し番号 */
  number: number
  fps: Fps
  /** マーカーの時刻ではなく、いま表示している時刻を出したいときに使う */
  timeOverride?: number
}

export type FrameBox = { x: number; y: number; w: number; h: number }

export type FrameText = {
  type: 'text'
  name: string
  /** 折り返し済みの行 */
  lines: string[]
  x: number
  /** 1行目の y。baseline の決め方に従う */
  y: number
  size: number
  lineHeight: number
  weight: number
  mono?: boolean
  color: string
  align: 'left' | 'center'
  baseline: 'alphabetic' | 'middle' | 'top'
}

/** Vコン1枚を作っている部品。並び順に重ねて描く */
export type FrameItem = (
  | ({ type: 'rect'; name: string; color: string } & FrameBox)
  | ({ type: 'image'; name: string; src: string } & FrameBox)
  | FrameText
) & {
  /** どの項目と一緒に切り替わるか。番号とタイムコードはカットのあいだ変わらない */
  part: SwitchKind | 'fixed'
}

export function frameFont(item: Pick<FrameText, 'weight' | 'size' | 'mono'>): string {
  return `${item.weight} ${item.size}px ${item.mono ? MONO : SANS}`
}

/**
 * 何をどこに置くかを決める。canvas に描くのも After Effects に渡すのもこの結果を使う。
 * ctx は文字幅を測るためだけに使う。
 */
export function layoutFrame(ctx: CanvasRenderingContext2D, input: FrameInput & { cut: Cut }): FrameItem[] {
  const { cut, number, fps } = input
  const items: FrameItem[] = []
  let part: FrameItem['part'] = 'fixed'
  type Loose<T> = T extends unknown ? Omit<T, 'part'> : never
  const add = (...list: Loose<FrameItem>[]) => items.push(...list.map((item) => ({ ...item, part }) as FrameItem))

  // ── カットナンバー（左上）
  add({
    type: 'text',
    name: 'カット番号',
    lines: [`#${number}`],
    x: NUMBER.x,
    y: NUMBER.baseline,
    size: NUMBER.size,
    lineHeight: NUMBER.size,
    weight: 800,
    color: '#111111',
    align: 'left',
    baseline: 'alphabetic',
  })

  // ── タイムコード（上部中央・黒地に白）
  const timecode: FrameText = {
    type: 'text',
    name: 'タイムコード',
    lines: [formatTimecode(input.timeOverride ?? cut.start, fps)],
    x: 0,
    y: TIMECODE.top + TIMECODE.height / 2 + 1,
    size: TIMECODE.size,
    lineHeight: TIMECODE.size,
    weight: 700,
    mono: true,
    color: '#ffffff',
    align: 'left',
    baseline: 'middle',
  }
  ctx.font = frameFont(timecode)
  const tcWidth = ctx.measureText(timecode.lines[0]).width + TIMECODE.padX * 2
  const tcX = (FRAME_WIDTH - tcWidth) / 2
  timecode.x = tcX + TIMECODE.padX
  add(
    { type: 'rect', name: 'タイムコード 地', color: '#000000', x: tcX, y: TIMECODE.top, w: tcWidth, h: TIMECODE.height },
    timecode,
  )

  part = 'bg'
  // ── メイン枠（背景色 → 背景画像 → メイン文字）
  add({ type: 'rect', name: 'メイン 背景色', color: cut.bgColor || '#ffffff', ...MAIN })
  if (cut.bgImage) add({ type: 'image', name: 'メイン 画像', src: cut.bgImage, ...MAIN })

  part = 'text'
  if (cut.text) {
    const inner = { w: MAIN.w - 80, h: MAIN.h - 60 }
    const { size, lines, lineHeight } = fitText(ctx, cut.text, inner, {
      max: 72,
      min: 20,
      lineHeightRatio: 1.35,
      respectBreaks: true,
    })
    add({
      type: 'text',
      name: 'メイン文字',
      lines,
      x: MAIN.x + MAIN.w / 2,
      y: MAIN.y + MAIN.h / 2 - (lines.length * lineHeight) / 2 + lineHeight / 2,
      size,
      lineHeight,
      // 行組みを測ったときと同じウェイトで描かないと、折り返し位置がずれる
      weight: 800,
      color: cut.textColor || '#000000',
      align: 'center',
      baseline: 'middle',
    })
  }

  part = 'note'
  // ── メモ文字（メイン枠の右）
  if (cut.note) {
    const { size, lines, lineHeight } = fitText(ctx, cut.note, MEMO, {
      max: 30,
      min: 13,
      lineHeightRatio: 1.5,
      weight: '700',
    })
    add({
      type: 'text',
      name: 'メモ',
      lines,
      x: MEMO.x,
      y: MEMO.y,
      size,
      lineHeight,
      weight: 700,
      color: '#111111',
      align: 'left',
      baseline: 'top',
    })
  }

  part = 'refs'
  // ── reference 画像と説明（無ければ何も描かない）
  cut.refs.forEach((ref, i) => {
    const box = { x: PAD + i * (REF.w + REF.gap), y: REF.y, w: REF.w, h: REF.h }
    add(
      { type: 'rect', name: `参考${i + 1} 地`, color: '#ffffff', ...box },
      { type: 'image', name: `参考${i + 1} 画像`, src: ref.src, ...box },
    )
    if (ref.caption) {
      const caption: FrameText = {
        type: 'text',
        name: `参考${i + 1} 説明`,
        lines: [],
        x: box.x,
        y: CAPTION.top,
        size: CAPTION.size,
        lineHeight: CAPTION.lineHeight,
        weight: 700,
        color: '#111111',
        align: 'left',
        baseline: 'top',
      }
      ctx.font = frameFont(caption)
      caption.lines = wrapText(ctx, ref.caption, REF.w).slice(0, CAPTION.maxLines)
      add(caption)
    }
  })

  return items
}

/**
 * ctx は 1920x1080 の座標系で描かれる。呼び出し側で ctx.scale() しておくこと。
 * 画像がまだ読み込めていない場合は、その部分だけ空けて描く（読み込み後に再描画される）。
 */
export function drawFrame(ctx: CanvasRenderingContext2D, input: FrameInput) {
  const { cut } = input

  ctx.save()
  ctx.fillStyle = PAGE_BG
  ctx.fillRect(0, 0, FRAME_WIDTH, FRAME_HEIGHT)

  if (cut) {
    for (const item of layoutFrame(ctx, { ...input, cut })) {
      if (item.type === 'rect') {
        ctx.fillStyle = item.color
        ctx.fillRect(item.x, item.y, item.w, item.h)
      } else if (item.type === 'image') {
        const img = peekImage(item.src)
        if (img) drawContained(ctx, img, img.naturalWidth, img.naturalHeight, item)
      } else {
        ctx.fillStyle = item.color
        ctx.font = frameFont(item)
        ctx.textAlign = item.align
        ctx.textBaseline = item.baseline
        item.lines.forEach((line, i) => ctx.fillText(line, item.x, item.y + i * item.lineHeight))
      }
    }
  }
  ctx.restore()
}

/** そのカットで描かれる文字を、切り替えの分も含めて全部あげる（フォントのサブセット先読み用） */
export function frameTextContent(cut: Cut): string {
  return allContents(cut)
    .flatMap((c) => [c.text ?? '', c.note ?? '', ...(c.refs ?? []).map((r) => r.caption)])
    .join('')
}

/** そのカットが描画に必要とする画像を、切り替えの分も含めて全部あげる（書き出し前の先読み用） */
export function frameImageSources(cut: Cut): string[] {
  return allContents(cut).flatMap((c) => [...(c.refs ?? []).map((r) => r.src), ...(c.bgImage ? [c.bgImage] : [])])
}
