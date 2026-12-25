/**
 * 音源のピーク（振幅の包絡線）を作る。
 * デコードは重いので音源読込時に1回だけ行い、結果を使い回す。
 * ズームやリサイズのときは resamplePeaks() でこの配列から間引くだけにする。
 */
export type Peaks = {
  /** バケットごとの最小値（-1..0） */
  min: Float32Array
  /** バケットごとの最大値（0..1） */
  max: Float32Array
  duration: number
}

/** 元データの解像度。これ以上細かくしても画面では見えない */
const BUCKETS_PER_SECOND = 120
const MAX_BUCKETS = 60_000

export async function decodePeaks(blob: Blob): Promise<Peaks> {
  const arrayBuffer = await blob.arrayBuffer()
  const ctx = new OfflineAudioContext(1, 1, 44100)
  let buffer: AudioBuffer
  try {
    buffer = await ctx.decodeAudioData(arrayBuffer)
  } catch {
    throw new Error('この音声ファイルはブラウザでデコードできませんでした（mp3 / wav / m4a / ogg などをお試しください）')
  }

  const duration = buffer.duration
  const bucketCount = Math.min(MAX_BUCKETS, Math.max(1, Math.ceil(duration * BUCKETS_PER_SECOND)))
  const min = new Float32Array(bucketCount)
  const max = new Float32Array(bucketCount)

  const channels: Float32Array[] = []
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c))

  const samplesPerBucket = buffer.length / bucketCount

  for (let b = 0; b < bucketCount; b++) {
    const from = Math.floor(b * samplesPerBucket)
    const to = Math.min(buffer.length, Math.floor((b + 1) * samplesPerBucket))
    let lo = 0
    let hi = 0
    for (let i = from; i < to; i++) {
      // 全チャンネルを平均してモノラル化
      let v = 0
      for (let c = 0; c < channels.length; c++) v += channels[c][i]
      v /= channels.length
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    min[b] = lo
    max[b] = hi
  }

  return { min, max, duration }
}

/**
 * ピーク配列の一部（fromFrac..toFrac の区間）を columns 本に間引く。
 * ズームしていても canvas は「見えている範囲」だけを描くので、
 * canvas の最大幅にぶつからず、拡大しても描画コストが増えない。
 */
export function resamplePeaksRange(
  peaks: Peaks,
  fromFrac: number,
  toFrac: number,
  columns: number,
): { min: Float32Array; max: Float32Array } {
  const n = Math.max(1, Math.floor(columns))
  const outMin = new Float32Array(n)
  const outMax = new Float32Array(n)
  const total = peaks.min.length

  const startIdx = Math.max(0, Math.min(total, fromFrac * total))
  const endIdx = Math.max(startIdx, Math.min(total, toFrac * total))
  const step = (endIdx - startIdx) / n

  for (let i = 0; i < n; i++) {
    const from = Math.floor(startIdx + i * step)
    const to = Math.max(from + 1, Math.min(total, Math.floor(startIdx + (i + 1) * step)))
    let lo = 0
    let hi = 0
    for (let j = from; j < to; j++) {
      if (peaks.min[j] < lo) lo = peaks.min[j]
      if (peaks.max[j] > hi) hi = peaks.max[j]
    }
    outMin[i] = lo
    outMax[i] = hi
  }
  return { min: outMin, max: outMax }
}

/** <audio> を使わずに尺だけ知りたいとき（読み込んだ音源が別テイクでないかの照合用） */
export function probeDuration(blob: Blob): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const el = new Audio()
    el.preload = 'metadata'
    el.onloadedmetadata = () => {
      URL.revokeObjectURL(url)
      resolve(el.duration)
    }
    el.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('音源の読み込みに失敗しました'))
    }
    el.src = url
  })
}
