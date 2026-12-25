/**
 * 参考画像は .vcon.json に data URL で埋め込むので、貼る前に縮小しておく。
 * 元のまま入れると数MBの写真1枚でプロジェクトファイルが共有できないサイズになる。
 */
const MAX_EDGE = 1280
const QUALITY = 0.82

export async function fileToResizedDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('画像ファイルではありません')

  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  const w = Math.max(1, Math.round(bitmap.width * scale))
  const h = Math.max(1, Math.round(bitmap.height * scale))

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('画像の変換に失敗しました')
  ctx.drawImage(bitmap, 0, 0, w, h)
  bitmap.close()

  // PNG でも透過を使っていなければ JPEG にする。
  // スクショを参考に貼るケースが多く、PNG のままだと 1 枚で数百 KB 増えてしまうため。
  const keepPng = file.type === 'image/png' && hasTransparency(ctx, w, h)
  return canvas.toDataURL(keepPng ? 'image/png' : 'image/jpeg', QUALITY)
}

function hasTransparency(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
  const { data } = ctx.getImageData(0, 0, w, h)
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 255) return true
  }
  return false
}
