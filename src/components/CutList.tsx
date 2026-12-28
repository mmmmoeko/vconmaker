import { memo, useEffect, useRef, useState } from 'react'
import { DEFAULT_TEXT_COLOR, type Cut, type Fps } from '../types'
import { cutEnd, useProjectStore, type FocusRequest } from '../store/projectStore'
import { engine } from '../audio/engine'
import { formatTimecode, parseTimecode } from '../lib/time'
import CutForm, { ColorInput } from './CutForm'
import SwitchList, { showAt } from './SwitchList'
import { phaseStart } from '../lib/switches'
import { useShareStore } from '../share/session'

export default function CutList() {
  const cuts = useProjectStore((s) => s.project.cuts)
  const fps = useProjectStore((s) => s.project.fps)
  const selectedId = useProjectStore((s) => s.selectedId)
  const duration = useProjectStore((s) => s.project.audio?.duration ?? 0)
  const focusRequest = useProjectStore((s) => s.focusRequest)
  const hasAudio = useProjectStore((s) => Boolean(s.project.audio))
  const addCutAt = useProjectStore((s) => s.addCutAt)
  const members = useShareStore((s) => s.members)

  return (
    <section className="flex h-full min-h-0 w-[540px] shrink-0 flex-col border-r border-line bg-surface">
      <header className="flex items-center gap-2 border-b border-line px-3 py-2 text-xs">
        <span className="font-bold text-ink">カット</span>
        <span className="text-muted">{cuts.length}</span>
        <button
          type="button"
          onClick={() => addCutAt(engine.getTime())}
          disabled={!hasAudio}
          className="btn ml-auto text-xs"
        >
          ＋ 追加
        </button>
      </header>

      {cuts.length > 0 && (
        <div className="flex items-center gap-2 border-b border-line bg-subtle px-2.5 py-1 text-[10px] tracking-wide text-muted">
          <span className="w-6 shrink-0 text-right">#</span>
          <span className="w-[7.5rem] shrink-0 text-center">タイムコード</span>
          <span className="flex-1 pl-1">メイン文字 ／ メモ文字</span>
        </div>
      )}

      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto">
        {cuts.length === 0 ? (
          <p className="px-3 py-8 text-center text-xs leading-relaxed text-muted">
            {hasAudio ? (
              <>
                波形をダブルクリックするか
                <br />
                <b className="text-ink">N</b> キーで ▲ を打つと
                <br />
                ここにカットができます
              </>
            ) : (
              <>
                楽曲ファイルを読み込むと
                <br />
                00:00:00:00 に最初のカットができます
              </>
            )}
          </p>
        ) : (
          <ul>
            {cuts.map((cut, i) => (
              <Row
                key={cut.id}
                cut={cut}
                number={i + 1}
                fps={fps}
                end={cutEnd(cuts, i, duration)}
                selected={cut.id === selectedId}
                focusRequest={focusRequest?.id === cut.id ? focusRequest : null}
                editors={members
                  .filter((m) => m.cutId === cut.id)
                  .map((m) => m.name)
                  .join('、')}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

type RowProps = {
  cut: Cut
  number: number
  fps: Fps
  end: number
  selected: boolean
  focusRequest: FocusRequest | null
  /** 共有中、このカットを開いている他の人の名前 */
  editors: string
}

function RowImpl({ cut, number, fps, end, selected, focusRequest, editors }: RowProps) {
  const moveCut = useProjectStore((s) => s.moveCut)
  const updateCut = useProjectStore((s) => s.updateCut)
  const removeCut = useProjectStore((s) => s.removeCut)
  const duplicateCut = useProjectStore((s) => s.duplicateCut)
  const selectCut = useProjectStore((s) => s.selectCut)
  const consumeFocusRequest = useProjectStore((s) => s.consumeFocusRequest)

  const liRef = useRef<HTMLLIElement>(null)
  const timeRef = useRef<HTMLInputElement>(null)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const timeFocused = useRef(false)
  const timeEdited = useRef(false)
  const [timeText, setTimeText] = useState(() => formatTimecode(cut.start, fps))
  const [timeInvalid, setTimeInvalid] = useState(false)

  // ▲ をドラッグして動かしたぶんをタイムコード欄に反映する（入力中は上書きしない）
  useEffect(() => {
    if (!timeFocused.current) {
      setTimeText(formatTimecode(cut.start, fps))
      setTimeInvalid(false)
    }
  }, [cut.start, fps])

  useEffect(() => {
    if (!focusRequest) return
    const el = focusRequest.field === 'time' ? timeRef.current : textRef.current
    el?.focus()
    el?.select()
    liRef.current?.scrollIntoView({ block: 'nearest' })
    consumeFocusRequest()
  }, [focusRequest, consumeFocusRequest])

  useEffect(() => {
    if (selected) liRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  /** 最初の内容を直すとき、途中の切り替えが出ている位置にいたら頭に戻す */
  function showFirst() {
    const t = engine.getTime()
    if (t < end && phaseStart(cut, t) !== cut.start) showAt(cut.start)
  }

  function commitTime() {
    timeFocused.current = false
    // 触っていないなら書き戻さない。入力欄にいるあいだに他の人が動かした ▲ を元に戻してしまうため
    if (!timeEdited.current) {
      setTimeText(formatTimecode(cut.start, fps))
      engine.seek(cut.start)
      return
    }
    timeEdited.current = false
    const parsed = parseTimecode(timeText, fps)
    if (parsed === null) {
      setTimeInvalid(true)
      setTimeText(formatTimecode(cut.start, fps))
      window.setTimeout(() => setTimeInvalid(false), 800)
      return
    }
    moveCut(cut.id, parsed)
    setTimeText(formatTimecode(parsed, fps))
    engine.seek(parsed)
  }

  return (
    <li
      ref={liRef}
      className={`border-b border-line transition-colors ${
        selected ? 'bg-mint-50' : 'hover:bg-subtle'
      }`}
    >
      <div
        className="flex items-start gap-2 px-2.5 py-2"
        onPointerDown={(e) => {
          // 入力欄やボタンの上では通常の操作を邪魔しない
          const interactive = (e.target as HTMLElement).closest('input, textarea, button, select')
          if (interactive) {
            if (!selected) {
              selectCut(cut.id)
              engine.seek(cut.start)
            }
            return
          }
          // 選択済みの行をもう一度クリックしたら詳細を閉じる
          if (selected) {
            selectCut(null)
          } else {
            selectCut(cut.id)
            engine.seek(cut.start)
          }
        }}
      >
        <span
          className={`tabular w-6 shrink-0 pt-1.5 text-right text-xs font-bold ${
            selected ? 'text-mint-700' : 'text-muted'
          }`}
          title={`${formatTimecode(cut.start, fps)} – ${formatTimecode(end, fps)}`}
        >
          {number}
        </span>

        <div className="flex w-[7.5rem] shrink-0 flex-col items-center gap-1.5">
        <input
          ref={timeRef}
          value={timeText}
          onFocus={(e) => {
            timeFocused.current = true
            selectCut(cut.id)
            e.currentTarget.select()
          }}
          onChange={(e) => {
            timeEdited.current = true
            setTimeText(e.target.value)
          }}
          onBlur={commitTime}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitTime()
              textRef.current?.focus()
            } else if (e.key === 'Escape') {
              timeEdited.current = false
              setTimeText(formatTimecode(cut.start, fps))
              e.currentTarget.blur()
            }
          }}
          aria-label={`カット ${number} のタイムコード`}
          className={`tabular field w-full px-1.5 py-1 text-center text-sm ${
            timeInvalid ? 'border-danger text-danger' : ''
          }`}
        />
        {/* どのカットに色を付けたかが一覧で見えるように、背景色と文字色のチップを出す */}
        <div className="flex items-center gap-1">
          <span
            className="h-3 w-3 rounded-sm ring-1 ring-line-strong"
            style={{ background: cut.bgColor }}
            title={`背景色 ${cut.bgColor}`}
          />
          <span
            className="h-3 w-3 rounded-sm ring-1 ring-line-strong"
            style={{ background: cut.textColor }}
            title={`文字色 ${cut.textColor}`}
          />
          {cut.refs.length > 0 && (
            <span className="tabular pl-0.5 text-[10px] text-muted" title={`reference ${cut.refs.length} 枚`}>
              🖼{cut.refs.length}
            </span>
          )}
          {cut.switches && cut.switches.length > 0 && (
            <span className="tabular pl-0.5 text-[10px] text-muted" title={`途中の切り替え ${cut.switches.length} か所`}>
              ⇄{cut.switches.length}
            </span>
          )}
        </div>
        </div>

        <div className="min-w-0 flex-1 space-y-1">
          {editors && (
            <p className="truncate rounded bg-amber-50 px-2 py-0.5 text-[11px] text-amber-900">{editors} さんが編集中</p>
          )}
          <textarea
            ref={textRef}
            value={cut.text}
            rows={selected ? 3 : 1}
            onFocus={() => {
              selectCut(cut.id)
              showFirst()
            }}
            onChange={(e) => updateCut(cut.id, { text: e.target.value })}
            placeholder={number === 1 ? '例）イントロ 引きの全身' : 'メイン文字'}
            aria-label={`カット ${number} のメイン文字`}
            className="field w-full resize-none px-2 py-1.5 text-[15px] leading-snug"
          />
          {selected && (
            <SwitchList
              cut={cut}
              number={number}
              end={end}
              fps={fps}
              kind="text"
              editor={({ value, onChange, label, autoFocus }) => (
                <>
                  <textarea
                    value={value.text ?? ''}
                    rows={2}
                    autoFocus={autoFocus}
                    onChange={(e) => onChange({ text: e.target.value })}
                    placeholder="空のままなら、文字が消えます"
                    aria-label={label}
                    className="field w-full resize-none px-2 py-1 text-[15px] leading-snug"
                  />
                  <ColorInput
                    label={`${label}の色`}
                    value={value.textColor ?? ''}
                    fallback={DEFAULT_TEXT_COLOR}
                    onChange={(textColor) => onChange({ textColor })}
                  />
                </>
              )}
            />
          )}
          <textarea
            value={cut.note}
            rows={selected ? 2 : 1}
            onFocus={() => {
              selectCut(cut.id)
              showFirst()
            }}
            onChange={(e) => updateCut(cut.id, { note: e.target.value })}
            placeholder="メモ文字"
            aria-label={`カット ${number} のメモ文字`}
            className="body-text field w-full resize-none px-2 py-1 text-xs leading-snug text-ink-soft"
          />
          {selected && (
            <SwitchList
              cut={cut}
              number={number}
              end={end}
              fps={fps}
              kind="note"
              editor={({ value, onChange, label, autoFocus }) => (
                <textarea
                  value={value.note ?? ''}
                  rows={2}
                  autoFocus={autoFocus}
                  onChange={(e) => onChange({ note: e.target.value })}
                  placeholder="空のままなら、メモが消えます"
                  aria-label={label}
                  className="body-text field w-full resize-none px-2 py-1 text-xs leading-snug text-ink-soft"
                />
              )}
            />
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-0.5 pt-0.5">
          <button
            type="button"
            onClick={() => duplicateCut(cut.id)}
            className="rounded px-1 text-muted transition hover:bg-line hover:text-ink"
            title="複製"
            aria-label={`カット ${number} を複製`}
          >
            ⧉
          </button>
          <button
            type="button"
            onClick={() => removeCut(cut.id)}
            className="rounded px-1 text-muted transition hover:bg-danger/15 hover:text-danger"
            title="削除"
            aria-label={`カット ${number} を削除`}
          >
            ✕
          </button>
        </div>
      </div>

      {selected && <CutForm cut={cut} number={number} end={end} fps={fps} />}
    </li>
  )
}

const Row = memo(RowImpl)
