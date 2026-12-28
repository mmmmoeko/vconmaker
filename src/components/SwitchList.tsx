import { useEffect, useRef, useState } from 'react'
import type { Cut, CutContent, Fps, Switch, SwitchKind } from '../types'
import { engine } from '../audio/engine'
import { useDerivedFromTime } from '../audio/hooks'
import { formatTimecode, parseTimecode, snapToFrame } from '../lib/time'
import { SWITCH_LABELS, isInside } from '../lib/switches'
import { useProjectStore } from '../store/projectStore'

type EditorProps = {
  value: Partial<CutContent>
  onChange: (patch: Partial<CutContent>) => void
  label: string
  autoFocus: boolean
}

/** 1つの項目の、カットの途中での切り替え一覧と「＋ここで切り替え」 */
export default function SwitchList({
  cut,
  number,
  end,
  fps,
  kind,
  editor,
}: {
  cut: Cut
  number: number
  end: number
  fps: Fps
  kind: SwitchKind
  editor: (props: EditorProps) => React.ReactNode
}) {
  const addSwitch = useProjectStore((s) => s.addSwitch)
  const updateSwitch = useProjectStore((s) => s.updateSwitch)
  const [added, setAdded] = useState<string | null>(null)
  const canAdd = useDerivedFromTime((t) => isInside(cut, end, snapToFrame(t, fps)), [cut.start, end, fps])
  const list = (cut.switches ?? []).filter((s) => s.kind === kind)

  return (
    // 行の余白を押すと詳細が閉じるので、ここでの操作は伝えない
    <div className="space-y-1.5" onPointerDown={(e) => e.stopPropagation()}>
      {list.map((s) => {
        const inside = isInside(cut, end, s.at)
        return (
          <div
            key={s.id}
            onFocusCapture={() => inside && showAt(s.at)}
            className={`space-y-1 border-l-2 pl-2 ${inside ? 'border-mint-600' : 'border-line-strong opacity-60'}`}
          >
            <SwitchHeader cut={cut} number={number} fps={fps} value={s} inside={inside} />
            {editor({
              value: s.value,
              onChange: (patch) => updateSwitch(cut.id, s.id, patch),
              label: `カット ${number} の${SWITCH_LABELS[kind]}（${formatTimecode(s.at, fps)} から）`,
              autoFocus: s.id === added,
            })}
          </div>
        )
      })}
      <button
        type="button"
        disabled={!canAdd}
        onClick={() => setAdded(addSwitch(cut.id, kind, engine.getTime()))}
        className="rounded border border-dashed border-line-strong px-2 py-0.5 text-[11px] text-ink-soft transition hover:border-mint-600 hover:text-mint-700 disabled:cursor-not-allowed disabled:opacity-50"
        title={
          canAdd
            ? `再生位置から、${SWITCH_LABELS[kind]}だけを切り替える`
            : '再生位置をこのカットの途中に動かすと押せます'
        }
      >
        ＋ ここで{SWITCH_LABELS[kind]}を切り替え
      </button>
    </div>
  )
}

/** 編集しているものがプレビューに出るよう、再生位置を合わせる */
export function showAt(at: number) {
  if (!engine.isPlaying()) engine.seek(at)
}

function SwitchHeader({
  cut,
  number,
  fps,
  value,
  inside,
}: {
  cut: Cut
  number: number
  fps: Fps
  value: Switch
  inside: boolean
}) {
  const moveSwitch = useProjectStore((s) => s.moveSwitch)
  const removeSwitch = useProjectStore((s) => s.removeSwitch)
  const [text, setText] = useState(() => formatTimecode(value.at, fps))
  const edited = useRef(false)

  useEffect(() => {
    if (!edited.current) setText(formatTimecode(value.at, fps))
  }, [value.at, fps])

  function commit() {
    if (!edited.current) return
    edited.current = false
    const parsed = parseTimecode(text, fps)
    if (parsed !== null) moveSwitch(cut.id, value.id, parsed)
    // 範囲外なら動ける所までにとどまるので、実際に入った時刻を出し直す
    const now = useProjectStore
      .getState()
      .project.cuts.find((c) => c.id === cut.id)
      ?.switches?.find((s) => s.id === value.id)
    if (!now) return
    setText(formatTimecode(now.at, fps))
    showAt(now.at)
  }

  const label = SWITCH_LABELS[value.kind]
  return (
    <div className="flex items-center gap-1.5 text-[11px]">
      <input
        value={text}
        onChange={(e) => {
          edited.current = true
          setText(e.target.value)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
          else if (e.key === 'Escape') {
            edited.current = false
            setText(formatTimecode(value.at, fps))
          }
        }}
        aria-label={`カット ${number} の${label}を切り替えるタイムコード`}
        className="tabular field w-24 px-1 py-0.5 text-center"
      />
      <span className="text-muted">
        {inside ? 'から' : 'カットの外にあるので、映像には出ません'}
      </span>
      <button
        type="button"
        onClick={() => removeSwitch(cut.id, value.id)}
        className="ml-auto rounded px-1 text-muted hover:text-danger"
        aria-label={`カット ${number} の${label}の切り替え（${formatTimecode(value.at, fps)}）を削除`}
        title="この切り替えを削除"
      >
        ✕
      </button>
    </div>
  )
}
