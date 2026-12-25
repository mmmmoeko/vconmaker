import { resolveImage, useSharedImages } from './sharedImages'

/**
 * data URL から HTMLImageElement を作って使い回す。
 * canvas は同期的に描くので、読み込み済みのものだけを即返し、
 * まだのものは裏で読み込んで、終わったら購読者に知らせる。
 */
const cache = new Map<string, HTMLImageElement>()
const loading = new Map<string, Promise<HTMLImageElement>>()
const listeners = new Set<() => void>()

export function loadImage(source: string): Promise<HTMLImageElement> {
  const src = resolveImage(source)
  if (!src) return Promise.reject(new Error('画像がまだ届いていません'))
  const done = cache.get(src)
  if (done) return Promise.resolve(done)

  const inFlight = loading.get(src)
  if (inFlight) return inFlight

  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      cache.set(src, img)
      loading.delete(src)
      for (const cb of listeners) cb()
      resolve(img)
    }
    img.onerror = () => {
      loading.delete(src)
      reject(new Error('画像を読み込めませんでした'))
    }
    img.src = src
  })
  loading.set(src, promise)
  return promise
}

/** 読み込み済みなら返す。まだなら読み込みを始めて null を返す */
export function peekImage(source: string): HTMLImageElement | null {
  const src = resolveImage(source)
  if (!src) return null
  const done = cache.get(src)
  if (done) return done
  void loadImage(src).catch(() => {})
  return null
}

export function preloadImages(srcs: string[]): Promise<unknown> {
  return Promise.all(srcs.map((s) => loadImage(s).catch(() => null)))
}

/** 画像が1枚読み込み終わるたびに呼ばれる。プレビューの再描画に使う */
export function subscribeImages(cb: () => void): () => void {
  listeners.add(cb)
  // 共有の画像が届いたときも描き直す
  const stop = useSharedImages.subscribe(cb)
  return () => {
    stop()
    listeners.delete(cb)
  }
}
