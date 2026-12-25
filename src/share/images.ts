import type { Project } from '../types'
import { hashImage, imageSources, sharedHash, useSharedImages } from '../lib/sharedImages'
import { loadRoomImage, saveRoomImage } from '../store/persistence'
import { getImage, putImage, type Connection } from './api'
import type { Base, ImageRef } from './merge'

/** 1つの共有作品の、画像本体の送受信 */
export type ImageSync = {
  /** 送り終えた画像の目印。ここに無い画像は、まだ相手に知らせない */
  ref: ImageRef
  /** 前回までに送り終えたものを見分ける。最初の同期より先に済ませる */
  recognize: (project: Project, base: Base) => Promise<void>
  /** 足りない画像を送り、受け取る。失敗したら例外。次の同期のときにまたやり直す */
  upload: () => Promise<void>
  download: () => Promise<void>
}

const PNG_JPEG_WEBP = /^data:image\/(png|jpeg|webp);base64,/

export function createImageSync(
  roomId: string,
  conn: Connection,
  current: () => Project | null,
  onProgress: (sending: number, receiving: number) => void,
  onUploaded: () => void,
): ImageSync {
  const sent = new Map<string, string>()
  let sending = 0
  let receiving = 0
  let uploading: Promise<void> | null = null
  let downloading: Promise<void> | null = null

  const sources = () => {
    const project = current()
    return project ? imageSources(project) : []
  }
  const toSend = () => sources().filter((src) => sharedHash(src) === null && !sent.has(src))
  const toReceive = () =>
    sources()
      .map(sharedHash)
      .filter((h): h is string => h !== null && !useSharedImages.getState()[h])

  async function uploadAll() {
    // 送っているあいだに貼られた画像も拾う
    for (let list = toSend(); list.length; list = toSend()) {
      sending = list.length
      onProgress(sending, receiving)
      await pool(list, 2, async (src) => {
        const hash = await hashImage(src)
        await putImage(conn, hash, src)
        sent.set(src, hash)
        onProgress(--sending, receiving)
        onUploaded()
      })
    }
  }

  async function downloadAll() {
    const failed = new Set<string>()
    let error: unknown
    const list = () => toReceive().filter((h) => !failed.has(h))
    for (let rest = list(); rest.length; rest = list()) {
      receiving = rest.length
      onProgress(sending, receiving)
      await pool(rest, 4, async (hash) => {
        try {
          let dataUrl = await loadRoomImage(roomId, hash)
          if (!dataUrl) {
            dataUrl = await getImage(conn, hash)
            if (!PNG_JPEG_WEBP.test(dataUrl) || (await hashImage(dataUrl)) !== hash) throw new Error('画像が壊れています')
            await saveRoomImage(roomId, hash, dataUrl)
          }
          useSharedImages.setState({ [hash]: dataUrl })
        } catch (e) {
          // 1枚だめでも、残りは受け取る
          failed.add(hash)
          error = e
        }
        onProgress(sending, --receiving)
      })
    }
    if (error) throw error
  }

  return {
    ref: (src) => sharedHash(src) ?? sent.get(src),
    recognize: async (project, base) => {
      const known = new Set<string>()
      for (const cut of Object.values(base.cuts)) {
        if (cut.bgImage) known.add(cut.bgImage)
        for (const [hash] of JSON.parse(cut.refs ?? '[]') as [string, string][]) known.add(hash)
      }
      if (!known.size) return
      for (const src of imageSources(project)) {
        if (sharedHash(src) !== null) continue
        const hash = await hashImage(src)
        if (known.has(hash)) sent.set(src, hash)
      }
    },
    upload: () =>
      (uploading ??= uploadAll().finally(() => {
        uploading = null
        sending = 0
        onProgress(sending, receiving)
      })),
    download: () =>
      (downloading ??= downloadAll().finally(() => {
        downloading = null
        receiving = 0
        onProgress(sending, receiving)
      })),
  }
}

async function pool<T>(items: T[], size: number, run: (item: T) => Promise<void>) {
  const queue = [...items]
  await Promise.all(
    Array.from({ length: size }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item)
    }),
  )
}
