import type { Fps } from '../types'

/**
 * タイムコードは HH:MM:SS:FF（ドロップフレームなし）。
 * 内部では常に秒で持ち、表示と入力のときだけ fps を使って変換する。
 */
export function formatTimecode(seconds: number, fps: Fps): string {
  const totalFrames = Math.max(0, Math.round(seconds * fps))
  const ff = totalFrames % fps
  const totalSeconds = Math.floor(totalFrames / fps)
  const ss = totalSeconds % 60
  const mm = Math.floor(totalSeconds / 60) % 60
  const hh = Math.floor(totalSeconds / 3600)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(hh)}:${p(mm)}:${p(ss)}:${p(ff)}`
}

/**
 * タイムコード文字列を秒にする。右から FF, SS, MM, HH の順に解釈するので、
 * "12:05"（12秒5フレーム）や "1:30:00"（1分30秒0フレーム）のような省略も受け付ける。
 * 数字だけならフレーム数とみなす。解釈できなければ null。
 */
export function parseTimecode(input: string, fps: Fps): number | null {
  const raw = input.trim().replace(/[：;；.]/g, ':')
  if (raw === '') return null

  const parts = raw.split(':')
  if (parts.length > 4) return null

  const nums: number[] = []
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null
    nums.push(Number(p))
  }

  // 右から フレーム・秒・分・時
  const [ff = 0, ss = 0, mm = 0, hh = 0] = [...nums].reverse()
  const totalFrames = ff + (ss + mm * 60 + hh * 3600) * fps
  return totalFrames / fps
}

/** 波形の目盛りなど、ざっくり位置がわかればいいところ用の短い表記 */
export function formatClock(seconds: number): string {
  const t = Math.max(0, seconds)
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

/** 秒をフレーム境界に合わせる。▲ の位置は必ずフレーム上に乗せる */
export function snapToFrame(seconds: number, fps: Fps): number {
  return Math.round(seconds * fps) / fps
}
