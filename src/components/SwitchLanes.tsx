import { useRef, useState } from 'react'
import type { Cut, CutContent, Fps, Switch, SwitchKind } from '../types'
import { engine } from '../audio/engine'
import { useProjectStore } from '../store/projectStore'
import { formatTimecode, snapToFrame } from '../lib/time'
import { SWITCH_KINDS, SWITCH_LABELS, isInside, segments } from '../lib/switches'

const LANE_HEIGHT = 18
const SHORT_LABELS: Record<SwitchKind, string> = { text: '文字', bg: '背景', refs: '参考', note: 'メモ' }
export const LANES_HEIGHT = LANE_HEIGHT * SWITCH_KINDS.length + 6

/** ドラッグの刻み。▲ と同じで、既定は 0.1 秒、Alt でフレーム単位 */
const SNAP = 0.1

/** 波形の下に、選んだカットの4項目がいつ何を出すかを帯で並べる */
export default function SwitchLanes({
  cut,
  end,
  fps,
  pxPerSecond,
  originX,
  timeAtClientX,
}: {
  cut: Cut
  end: number
  fps: Fps
  pxPerSecond: number
  originX: number
  timeAtClientX: (clientX: number) => number | null
}) {
  const addSwitch = useProjectStore((s) => s.addSwitch)

  return (
    <div
      className="relative border-t border-line bg-subtle pt-1"
      style={{ height: LANES_HEIGHT }}
      // ここでのダブルクリックを、カットの追加と取り違えない
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {SWITCH_KINDS.map((kind) => (
        <div key={kind} className="relative" style={{ height: LANE_HEIGHT }}>
          {/* 横に動かしても、どの行か分かるように左端に残す */}
          <span
            className="pointer-events-none sticky left-0 z-20 block w-[26px] bg-subtle text-center text-[10px] text-muted"
            style={{ height: LANE_HEIGHT, lineHeight: `${LANE_HEIGHT - 1}px` }}
          >
            {SHORT_LABELS[kind]}
          </span>
          {segments(cut, end, kind).map((seg) => (
            <div
              key={seg.switch?.id ?? 'first'}
              className="absolute top-px truncate rounded-sm bg-mint-50 px-1.5 text-[10px] text-ink-soft ring-1 ring-mint-600/40"
              style={{
                left: originX + seg.from * pxPerSecond,
                width: Math.max(1, (seg.to - seg.from) * pxPerSecond),
                height: LANE_HEIGHT - 3,
                lineHeight: `${LANE_HEIGHT - 3}px`,
              }}
              title={`${SWITCH_LABELS[kind]}：${formatTimecode(seg.from, fps)} – ${formatTimecode(seg.to, fps)}｜ダブルクリックで切り替えを足す`}
              onDoubleClick={(e) => {
                const t = timeAtClientX(e.clientX)
                if (t === null) return
                addSwitch(cut.id, kind, t)
                engine.seek(snapToFrame(t, fps))
              }}
            >
              {summary(kind, seg.switch?.value ?? cut)}
            </div>
          ))}
          {(cut.switches ?? [])
            .filter((s) => s.kind === kind && isInside(cut, end, s.at))
            .map((s) => (
              <Handle key={s.id} cut={cut} value={s} fps={fps} pxPerSecond={pxPerSecond} originX={originX} />
            ))}
        </div>
      ))}
    </div>
  )
}

function summary(kind: SwitchKind, content: Partial<CutContent>): string {
  if (kind === 'text') return content.text || '（なし）'
  if (kind === 'note') return content.note || '（なし）'
  if (kind === 'refs') return content.refs?.length ? `${content.refs.length} 枚` : '（なし）'
  return content.bgImage ? '画像' : '色だけ'
}

/** 帯の境目。ドラッグで切り替わる時刻を動かす */
function Handle({
  cut,
  value,
  fps,
  pxPerSecond,
  originX,
}: {
  cut: Cut
  value: Switch
  fps: Fps
  pxPerSecond: number
  originX: number
}) {
  const moveSwitch = useProjectStore((s) => s.moveSwitch)
  const drag = useRef<{ startX: number; startTime: number } | null>(null)
  const [dragging, setDragging] = useState(false)

  function apply(e: React.PointerEvent) {
    const d = drag.current
    // 押しただけで時刻が丸められないよう、動かしたときだけ反映する
    if (!d || pxPerSecond <= 0 || (e.clientX === d.startX && !dragging)) return
    setDragging(true)
    const raw = d.startTime + (e.clientX - d.startX) / pxPerSecond
    moveSwitch(cut.id, value.id, e.altKey ? snapToFrame(raw, fps) : Math.round(raw / SNAP) * SNAP)
    const now = useProjectStore
      .getState()
      .project.cuts.find((c) => c.id === cut.id)
      ?.switches?.find((s) => s.id === value.id)
    if (now) engine.seek(now.at)
  }

  function stop(e: React.PointerEvent) {
    if (!drag.current) return
    if (e.type === 'pointerup') apply(e)
    drag.current = null
    setDragging(false)
  }

  return (
    <div
      role="slider"
      aria-label={`${SWITCH_LABELS[value.kind]}の切り替え ${formatTimecode(value.at, fps)}`}
      aria-valuenow={Math.round(value.at * 100) / 100}
      aria-valuemin={0}
      tabIndex={-1}
      className="absolute top-0 z-10 -translate-x-1/2 cursor-ew-resize touch-none"
      style={{ left: originX + value.at * pxPerSecond, width: 10, height: LANE_HEIGHT - 1 }}
      title={`${formatTimecode(value.at, fps)}｜ドラッグで移動（Alt でフレーム単位）`}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.stopPropagation()
        e.preventDefault()
        engine.seek(value.at)
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { startX: e.clientX, startTime: value.at }
      }}
      onPointerMove={apply}
      onPointerUp={stop}
      onPointerCancel={stop}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="mx-auto h-full w-[3px] rounded bg-mint-700" />
      {dragging && (
        <div className="tabular pointer-events-none absolute -top-0.5 left-3 z-20 rounded bg-ink px-1.5 py-0.5 text-[11px] font-bold whitespace-nowrap text-white">
          {formatTimecode(value.at, fps)}
        </div>
      )}
    </div>
  )
}
