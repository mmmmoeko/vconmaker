import { memo, useRef, useState } from 'react'
import type { Cut, Fps } from '../types'
import { engine } from '../audio/engine'
import { useProjectStore } from '../store/projectStore'
import { formatTimecode, snapToFrame } from '../lib/time'

export const MARKER_LANE = 30

type Props = {
  cut: Cut
  /** 表示上の通し番号（1 始まり） */
  number: number
  selected: boolean
  fps: Fps
  /** 秒 → コンテンツ座標（px） */
  pxPerSecond: number
  /** トラックの左端。両端の余白ぶんだけ内側から始まる */
  originX: number
  height: number
  /** 次のマーカーまでの距離（px）。詰まっているときはラベルを省く */
  gapToNext: number
  /** ▲ の右クリック。メニューは親（WaveformTrack）が出す */
  onContextMenu: (e: React.MouseEvent) => void
}

/** ドラッグの刻み。既定は 0.1 秒、Alt でフレーム単位 */
const SNAP = 0.1

function MarkerImpl({
  cut,
  number,
  selected,
  fps,
  pxPerSecond,
  originX,
  height,
  gapToNext,
  onContextMenu,
}: Props) {
  const moveCut = useProjectStore((s) => s.moveCut)
  const selectCut = useProjectStore((s) => s.selectCut)
  const requestFocus = useProjectStore((s) => s.requestFocus)
  const [dragTime, setDragTime] = useState<number | null>(null)
  const drag = useRef<{ pointerId: number; startX: number; startTime: number } | null>(null)

  const showText = gapToNext > 90 && cut.text.length > 0
  const showLabel = gapToNext > 24

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    // 波形側のクリック（シーク）や新規カット追加に伝播させない
    e.stopPropagation()
    e.preventDefault()
    selectCut(cut.id)
    engine.seek(cut.start)
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { pointerId: e.pointerId, startX: e.clientX, startTime: cut.start }
    setDragTime(cut.start)
  }

  function applyDrag(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId || pxPerSecond <= 0) return
    const deltaSeconds = (e.clientX - d.startX) / pxPerSecond
    const raw = Math.max(0, d.startTime + deltaSeconds)
    // Alt を押しているあいだはフレーム単位、ふだんは 0.1 秒刻み
    const next = e.altKey ? snapToFrame(raw, fps) : Math.round(raw / SNAP) * SNAP
    setDragTime(next)
    moveCut(cut.id, next)
    // ドラッグしながら絵合わせできるよう、プレビューもその時刻へ追従させる
    engine.seek(next)
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    e.stopPropagation()
    applyDrag(e)
  }

  function endDrag(e: React.PointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    e.stopPropagation()
    // 離した位置が最後の pointermove とずれていることがあるので、ここでも確定させる
    if (e.type === 'pointerup') applyDrag(e)
    drag.current = null
    setDragTime(null)
  }

  const dragging = dragTime !== null
  const active = selected || dragging

  return (
    <div
      className="pointer-events-none absolute top-0 z-20 select-none"
      style={{ left: originX + cut.start * pxPerSecond, height }}
      data-marker-id={cut.id}
    >
      <div
        className="absolute top-0 w-px"
        style={{ height, background: active ? '#2f7d6e' : 'rgba(70,168,148,0.45)' }}
      />

      <div
        role="slider"
        aria-label={`カット ${number} の位置`}
        aria-valuenow={Math.round(cut.start * 100) / 100}
        aria-valuemin={0}
        tabIndex={-1}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          selectCut(cut.id)
          onContextMenu(e)
        }}
        onDoubleClick={(e) => {
          e.stopPropagation()
          requestFocus(cut.id, 'text')
        }}
        className="pointer-events-auto absolute -translate-x-1/2 cursor-ew-resize touch-none"
        style={{ top: MARKER_LANE - 14, width: 22, height: 16, left: 0 }}
        title={`${formatTimecode(cut.start, fps)}｜ドラッグで移動（Alt でフレーム単位）`}
      >
        <div
          className="mx-auto transition-transform"
          style={{
            width: 0,
            height: 0,
            borderLeft: '7px solid transparent',
            borderRight: '7px solid transparent',
            borderBottom: `12px solid ${active ? '#2f7d6e' : '#7fbdb0'}`,
            transform: dragging ? 'scale(1.25)' : undefined,
          }}
        />
      </div>

      {showLabel && (
        <div
          className="pointer-events-none absolute whitespace-nowrap text-[10px] leading-none font-bold"
          style={{ top: 3, left: 6, color: active ? '#2f7d6e' : '#7c8b9a' }}
        >
          #{number}
          {showText && <span className="ml-1 font-normal text-muted">{cut.text.slice(0, 12)}</span>}
        </div>
      )}

      {dragging && (
        <div
          className="tabular pointer-events-none absolute -translate-x-1/2 rounded bg-ink px-1.5 py-0.5 text-[11px] font-bold text-white"
          style={{ top: MARKER_LANE + 2, left: 0 }}
        >
          {formatTimecode(dragTime, fps)}
        </div>
      )}
    </div>
  )
}

export const Marker = memo(MarkerImpl)
