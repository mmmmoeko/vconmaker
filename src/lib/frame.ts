import { FRAME_HEIGHT, FRAME_WIDTH, type Cut, type Fps } from '../types'
import { formatTimecode } from './time'
import { peekImage } from './imageCache'
import { FONT_STACK } from './fonts'

/**
 * Vコン1枚の絵。プレビューも MP4 書き出しもこの関数だけを使うので、
 * 画面で見えているものがそのまま書き出される。
 * 座標はすべて 1920x1080 基準で書き、ctx 側を scale して使う。
 */

const PAGE_BG = '#c9c9c9'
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

/**
 * ctx は 1920x1080 の座標系で描かれる。呼び出し側で ctx.scale() しておくこと。
 * 画像がまだ読み込めていない場合は、その部分だけ空けて描く（読み込み後に再描画される）。
 */
export function drawFrame(ctx: CanvasRenderingContext2D, input: FrameInput) {
  const { cut, number, fps } = input

  ctx.save()
  ctx.fillStyle = PAGE_BG
  ctx.fillRect(0, 0, FRAME_WIDTH, FRAME_HEIGHT)

  if (!cut) {
    ctx.restore()
    return
  }

  // ── カットナンバー（左上）
  ctx.fillStyle = '#111111'
  ctx.font = `800 ${NUMBER.size}px ${SANS}`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillText(`#${number}`, NUMBER.x, NUMBER.baseline)

  // ── タイムコード（上部中央・黒地に白）
  const tc = formatTimecode(input.timeOverride ?? cut.start, fps)
  ctx.font = `bold ${TIMECODE.size}px ${MONO}`
  const tcWidth = ctx.measureText(tc).width + TIMECODE.padX * 2
  const tcX = (FRAME_WIDTH - tcWidth) / 2
  ctx.fillStyle = '#000000'
  ctx.fillRect(tcX, TIMECODE.top, tcWidth, TIMECODE.height)
  ctx.fillStyle = '#ffffff'
  ctx.textBaseline = 'middle'
  ctx.fillText(tc, tcX + TIMECODE.padX, TIMECODE.top + TIMECODE.height / 2 + 1)

  // ── メイン枠（背景色 → 背景画像 → メイン文字）
  ctx.fillStyle = cut.bgColor || '#ffffff'
  ctx.fillRect(MAIN.x, MAIN.y, MAIN.w, MAIN.h)

  if (cut.bgImage) {
    const img = peekImage(cut.bgImage)
    if (img) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(MAIN.x, MAIN.y, MAIN.w, MAIN.h)
      ctx.clip()
      drawContained(ctx, img, img.naturalWidth, img.naturalHeight, MAIN)
      ctx.restore()
    }
  }

  if (cut.text) {
    const inner = { w: MAIN.w - 80, h: MAIN.h - 60 }
    const fitted = fitText(ctx, cut.text, inner, {
      max: 72,
      min: 20,
      lineHeightRatio: 1.35,
      respectBreaks: true,
    })
    ctx.fillStyle = cut.textColor || '#000000'
    // 行組みを測ったときと同じウェイトで描かないと、折り返し位置がずれる
    ctx.font = `800 ${fitted.size}px ${SANS}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const blockHeight = fitted.lines.length * fitted.lineHeight
    let y = MAIN.y + MAIN.h / 2 - blockHeight / 2 + fitted.lineHeight / 2
    for (const line of fitted.lines) {
      ctx.fillText(line, MAIN.x + MAIN.w / 2, y)
      y += fitted.lineHeight
    }
  }

  // ── メモ文字（メイン枠の右）
  if (cut.note) {
    const fitted = fitText(ctx, cut.note, MEMO, {
      max: 30,
      min: 13,
      lineHeightRatio: 1.5,
      weight: '700',
    })
    ctx.fillStyle = '#111111'
    ctx.font = `700 ${fitted.size}px ${SANS}`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    let y = MEMO.y
    for (const line of fitted.lines) {
      ctx.fillText(line, MEMO.x, y)
      y += fitted.lineHeight
    }
  }

  // ── reference 画像と説明（無ければ何も描かない）
  cut.refs.forEach((ref, i) => {
    const x = PAD + i * (REF.w + REF.gap)
    const box = { x, y: REF.y, w: REF.w, h: REF.h }

    ctx.fillStyle = '#ffffff'
    ctx.fillRect(box.x, box.y, box.w, box.h)

    const img = peekImage(ref.src)
    if (img) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(box.x, box.y, box.w, box.h)
      ctx.clip()
      drawContained(ctx, img, img.naturalWidth, img.naturalHeight, box)
      ctx.restore()
    }

    if (ref.caption) {
      ctx.fillStyle = '#111111'
      ctx.font = `700 ${CAPTION.size}px ${SANS}`
      ctx.textAlign = 'left'
      ctx.textBaseline = 'top'
      const lines = wrapText(ctx, ref.caption, REF.w).slice(0, CAPTION.maxLines)
      lines.forEach((line, li) => {
        ctx.fillText(line, box.x, CAPTION.top + li * CAPTION.lineHeight)
      })
    }
  })

  ctx.restore()
}

/** そのカットで描かれる文字を全部あげる（フォントのサブセット先読み用） */
export function frameTextContent(cut: Cut): string {
  return [cut.text, cut.note, ...cut.refs.map((r) => r.caption)].join('')
}

/** そのカットが描画に必要とする画像を全部あげる（書き出し前の先読み用） */
export function frameImageSources(cut: Cut): string[] {
  const srcs = cut.refs.map((r) => r.src)
  if (cut.bgImage) srcs.push(cut.bgImage)
  return srcs
}
