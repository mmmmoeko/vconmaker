import { useEffect, useRef } from 'react'
import { resamplePeaksRange, type Peaks } from '../lib/waveform'
import { formatClock } from '../lib/time'

export const RULER_HEIGHT = 20

type Props = {
  peaks: Peaks | null
  /** 見えている幅（CSS px） */
  viewWidth: number
  height: number
  /** 表示している区間（0..1） */
  fromFrac: number
  toFrac: number
  duration: number
  /** その区間を描く canvas 内の x 範囲。両端の余白ぶんだけ内側に入る */
  xStart: number
  xEnd: number
}

/** 尺に応じて目盛りの間隔を選ぶ */
function pickTickStep(visibleSeconds: number, spanWidth: number): number {
  const candidates = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
  const minPixelsPerTick = 70
  for (const step of candidates) {
    if ((step / visibleSeconds) * spanWidth >= minPixelsPerTick) return step
  }
  return candidates[candidates.length - 1]
}

export default function WaveformCanvas({
  peaks,
  viewWidth,
  height,
  fromFrac,
  toFrac,
  duration,
  xStart,
  xEnd,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || viewWidth <= 0) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(viewWidth * dpr)
    canvas.height = Math.round(height * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, viewWidth, height)

    ctx.fillStyle = '#f6f8fa'
    ctx.fillRect(0, 0, viewWidth, height)

    const waveTop = RULER_HEIGHT
    const waveHeight = height - RULER_HEIGHT
    const centerY = waveTop + waveHeight / 2

    const spanWidth = xEnd - xStart
    if (spanWidth <= 0) return

    const startTime = fromFrac * duration
    const endTime = toFrac * duration
    const visibleSeconds = Math.max(0.001, endTime - startTime)
    const xOf = (t: number) => xStart + ((t - startTime) / visibleSeconds) * spanWidth

    // 余白の部分に描き込まないよう、トラックの範囲で切り取る
    ctx.save()
    ctx.beginPath()
    ctx.rect(xStart, 0, spanWidth, height)
    ctx.clip()

    // 目盛り
    const step = pickTickStep(visibleSeconds, spanWidth)
    const firstTick = Math.ceil(startTime / step) * step
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace'
    ctx.textBaseline = 'top'
    for (let t = firstTick; t <= endTime + 1e-6; t += step) {
      const x = Math.round(xOf(t)) + 0.5
      ctx.strokeStyle = '#e3e9f0'
      ctx.beginPath()
      ctx.moveTo(x, waveTop)
      ctx.lineTo(x, height)
      ctx.stroke()

      ctx.fillStyle = '#8a99a8'
      ctx.fillText(step < 1 ? t.toFixed(1) : formatClock(t), x + 4, 4)
    }

    // 中心線
    ctx.strokeStyle = '#e3e9f0'
    ctx.beginPath()
    ctx.moveTo(xStart, Math.round(centerY) + 0.5)
    ctx.lineTo(xEnd, Math.round(centerY) + 0.5)
    ctx.stroke()

    if (peaks) {
      const columns = Math.max(1, Math.floor(spanWidth))
      const { min, max } = resamplePeaksRange(peaks, fromFrac, toFrac, columns)
      const half = waveHeight / 2 - 2
      ctx.fillStyle = '#86cfbf'
      for (let i = 0; i < columns; i++) {
        const top = centerY - max[i] * half
        const bottom = centerY - min[i] * half
        // 無音でも 1px は描いて、トラックが途切れて見えないようにする
        ctx.fillRect(xStart + i, top, 1, Math.max(1, bottom - top))
      }
    }

    ctx.restore()
  }, [peaks, viewWidth, height, fromFrac, toFrac, duration, xStart, xEnd])

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none block"
      style={{ width: viewWidth, height, position: 'sticky', left: 0 }}
    />
  )
}
