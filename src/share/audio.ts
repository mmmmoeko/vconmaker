import { hashImage } from '../lib/sharedImages'
import { getImage, putImage, type Connection } from './api'

/**
 * 楽曲本体の送受信。
 * 1回の通信で送れる大きさに限りがあるので、分割して画像と同じ置き場に入れる。
 * どの曲かは、分割した中身の目印を順に並べた文字列（audioKey）で表す。
 */
const PART_BYTES = 3 * 1024 * 1024
const MAX_BYTES = 150 * 1024 * 1024
const MIME = 'application/octet-stream'

export type Progress = (done: number, total: number) => void

const isAudioKey = (key: string) => /^[0-9a-f]{32}(\.[0-9a-f]{32})*$/.test(key)

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(new Error('楽曲ファイルを読めませんでした'))
    reader.readAsDataURL(blob)
  })
}

async function eachPart(count: number, size: number, run: (index: number) => Promise<void>) {
  let next = 0
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < count) await run(next++)
    }),
  )
}

export async function uploadAudio(conn: Connection, blob: Blob, onProgress: Progress): Promise<string> {
  if (blob.size > MAX_BYTES) throw new Error('楽曲ファイルが150MBを超えています。mp3 などに変換してください')
  const count = Math.max(1, Math.ceil(blob.size / PART_BYTES))
  const hashes = new Array<string>(count)
  let done = 0
  onProgress(0, count)
  await eachPart(count, 2, async (i) => {
    const data = await toBase64(blob.slice(i * PART_BYTES, (i + 1) * PART_BYTES))
    hashes[i] = await hashImage(data)
    await putImage(conn, hashes[i], `data:${MIME};base64,${data}`)
    onProgress(++done, count)
  })
  return hashes.join('.')
}

export async function downloadAudio(conn: Connection, key: string, onProgress: Progress): Promise<Blob> {
  if (!isAudioKey(key)) throw new Error('楽曲の情報が壊れています')
  const hashes = key.split('.')
  const parts = new Array<Blob>(hashes.length)
  let done = 0
  onProgress(0, hashes.length)
  await eachPart(hashes.length, 3, async (i) => {
    const data = (await getImage(conn, hashes[i])).split(',')[1] ?? ''
    if ((await hashImage(data)) !== hashes[i]) throw new Error('受け取った楽曲が壊れています')
    parts[i] = await (await fetch(`data:${MIME};base64,${data}`)).blob()
    onProgress(++done, hashes.length)
  })
  return new Blob(parts, { type: MIME })
}
