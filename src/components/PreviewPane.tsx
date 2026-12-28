import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FRAME_HEIGHT, FRAME_WIDTH } from '../types'
import { activeCutIndex, useProjectStore } from '../store/projectStore'
import { useDerivedFromTime } from '../audio/hooks'
import { drawFrame, frameTextContent } from '../lib/frame'
import { subscribeImages } from '../lib/imageCache'
import { ensureFontsFor } from '../lib/fonts'
import { contentAt, phaseStart } from '../lib/switches'

/**
 * プレビューは MP4 書き出しと同じ drawFrame() で描く。
 * 画面で見ているものと書き出される絵が必ず一致する。
 */
export default function PreviewPane() {
  const cuts = useProjectStore((s) => s.project.cuts)
  const fps = useProjectStore((s) => s.project.fps)
  const hasAudio = useProjectStore((s) => Boolean(s.project.audio))

  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [displayWidth, setDisplayWidth] = useState(0)
  const [assetTick, setAssetTick] = useState(0)

  const index = useDerivedFromTime((t) => activeCutIndex(cuts, t), [cuts])
  // カットの中の切り替えでも描き直す。変わるのは切り替わった瞬間だけ
  const at = useDerivedFromTime((t) => (cuts[index] ? phaseStart(cuts[index], t) : 0), [cuts, index])
  const cut = useMemo(() => (cuts[index] ? contentAt(cuts[index], at) : null), [cuts, index, at])

  // 表示できる最大サイズを測る（高さと幅の両方に収める）
  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      setDisplayWidth(Math.max(0, Math.min(w, (h * FRAME_WIDTH) / FRAME_HEIGHT)))
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 画像が読み込み終わったら描き直す
  useEffect(() => subscribeImages(() => setAssetTick((v) => v + 1)), [])

  // フォントのサブセットが揃ってから描き直す（揃う前だと代替フォントで描かれてしまう）
  useEffect(() => {
    let alive = true
    void ensureFontsFor(cut ? frameTextContent(cut) : '').then(() => {
      if (alive) setAssetTick((v) => v + 1)
    })
    return () => {
      alive = false
    }
  }, [cut])

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || displayWidth <= 0) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const displayHeight = (displayWidth * FRAME_HEIGHT) / FRAME_WIDTH
    canvas.width = Math.round(displayWidth * dpr)
    canvas.height = Math.round(displayHeight * dpr)
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) return
    const scale = (displayWidth * dpr) / FRAME_WIDTH
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    drawFrame(ctx, { cut, number: index + 1, fps })
  }, [cut, index, fps, displayWidth, assetTick])

  const displayHeight = (displayWidth * FRAME_HEIGHT) / FRAME_WIDTH

  return (
    <section className="flex min-h-0 flex-1 flex-col p-3 pb-0">
      <div className="mb-2 flex items-center gap-2 text-xs text-ink-soft">
        <span className="font-bold text-ink">プレビュー</span>
        <span className="text-muted">1920 × 1080 ／ 書き出される絵と同じもの</span>
      </div>

      <div ref={wrapRef} className="flex min-h-0 flex-1 items-center justify-center">
        {displayWidth > 0 && (
          <div className="relative">
            <canvas
              ref={canvasRef}
              style={{ width: displayWidth, height: displayHeight }}
              className="block rounded-lg shadow-sm ring-1 ring-line"
            />
            {!cut && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-lg text-center">
                {!hasAudio ? (
                  <p className="rounded-lg bg-surface/90 px-5 py-3 text-sm text-ink-soft shadow-sm">
                    まずは Vコンを付けたい楽曲を読み込みます
                  </p>
                ) : (
                  <p className="rounded-lg bg-surface/90 px-5 py-3 text-sm text-ink-soft shadow-sm">
                    {cuts.length === 0
                      ? '波形をダブルクリックしてカットを打ちます'
                      : '最初のカットより前です'}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
