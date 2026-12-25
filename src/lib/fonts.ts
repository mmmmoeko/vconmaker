/**
 * LINE Seed JP は Google Fonts から unicode-range で細かく分割されて配信される。
 * canvas は「そのとき読み込まれている字」だけで描いてしまうので、
 * 描く前に実際に使う文字を渡して、必要なサブセットを取り寄せておく必要がある。
 * これをやらないと、画面は正しいのに MP4 だけフォントが変わる、という事故になる。
 */
export const FONT_FAMILY = '"LINE Seed JP"'
export const FONT_STACK = `${FONT_FAMILY}, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", sans-serif`

const WEIGHTS = [400, 700, 800]

let warmUp: Promise<unknown> | null = null

/** 数字と記号など、必ず使う字を先に用意しておく */
export function warmUpFonts(): Promise<unknown> {
  if (!warmUp) {
    warmUp = Promise.all([
      ...WEIGHTS.map((w) => document.fonts.load(`${w} 100px ${FONT_FAMILY}`, '0123456789:#')),
      document.fonts.ready,
    ]).catch(() => undefined)
  }
  return warmUp
}

/** 指定した文字列を描くのに必要なサブセットを揃える */
export async function ensureFontsFor(text: string): Promise<void> {
  await warmUpFonts()
  if (!text) return
  // 同じ字を何度も要求しないよう、重複を落としてから渡す
  const unique = [...new Set(text)].join('')
  await Promise.all(
    WEIGHTS.map((w) => document.fonts.load(`${w} 100px ${FONT_FAMILY}`, unique).catch(() => undefined)),
  )
}
