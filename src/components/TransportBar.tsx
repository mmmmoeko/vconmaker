import { useRef } from 'react'
import { FPS_OPTIONS, type Fps } from '../types'
import { engine } from '../audio/engine'
import { useIsPlaying, useTimeSubscription } from '../audio/hooks'
import { useProjectStore } from '../store/projectStore'
import { formatTimecode } from '../lib/time'
import { pickAudio } from '../lib/openFile'

/**
 * 再生まわりの行。fps はタイムコードの解釈そのものなので、
 * タイムコードが表示されるこの行に置く。楽曲の名前と尺も「いま鳴っているもの」なので同居。
 */
export default function TransportBar() {
  const duration = useProjectStore((s) => s.project.audio?.duration ?? 0)
  const fps = useProjectStore((s) => s.project.fps)
  const setFps = useProjectStore((s) => s.setFps)
  const audio = useProjectStore((s) => s.project.audio)
  const audioLoading = useProjectStore((s) => s.audioLoading)
  const hasAudioBlob = useProjectStore((s) => Boolean(s.audioBlob))
  const cutCount = useProjectStore((s) => s.project.cuts.length)
  const timeRef = useRef<HTMLSpanElement>(null)
  const playing = useIsPlaying()

  useTimeSubscription((t) => {
    if (timeRef.current) timeRef.current.textContent = formatTimecode(t, fps)
  })

  const disabled = duration <= 0

  function handleFpsChange(next: Fps) {
    if (
      cutCount > 0 &&
      !window.confirm(
        `fps を ${next} に変えると、各カットの開始位置が新しいフレーム境界に合わせて微調整されます。変更しますか？`,
      )
    ) {
      return // 値は store から来ているので、何もしなければ表示は元に戻る
    }
    setFps(next)
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
      <button
        type="button"
        onClick={() => engine.toggle()}
        disabled={disabled}
        className="flex h-9 w-9 items-center justify-center rounded-full bg-mint text-[#10403a] transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40"
        title={playing ? '一時停止（Space）' : '再生（Space）'}
        aria-label={playing ? '一時停止' : '再生'}
      >
        {playing ? (
          <svg width="13" height="13" viewBox="0 0 14 14" fill="currentColor" aria-hidden>
            <rect x="1" y="0" width="4" height="14" rx="1" />
            <rect x="9" y="0" width="4" height="14" rx="1" />
          </svg>
        ) : (
          <svg width="13" height="13" viewBox="0 0 14 14" fill="currentColor" aria-hidden>
            <path d="M2 0.5 L13 7 L2 13.5 Z" />
          </svg>
        )}
      </button>

      <div className="tabular text-sm">
        <span ref={timeRef} className="text-base font-bold text-ink">
          {formatTimecode(0, fps)}
        </span>
        <span className="text-muted"> / {formatTimecode(duration, fps)}</span>
      </div>

      {hasAudioBlob || audioLoading ? (
        <div className="flex min-w-0 items-center gap-2 rounded-lg border border-line bg-subtle px-2 py-1 text-xs">
          <span aria-hidden>♪</span>
          <span className="max-w-56 truncate">{audioLoading ? '解析中…' : audio?.fileName}</span>
          <button
            type="button"
            onClick={() => void pickAudio()}
            className="shrink-0 text-mint-700 underline underline-offset-2 hover:text-mint-600"
          >
            差し替え
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => void pickAudio()} className="btn-primary text-xs">
          楽曲ファイルを選ぶ
        </button>
      )}

      <label className="flex items-center gap-1.5">
        <span className="text-[11px] text-muted">fps</span>
        <select
          value={fps}
          onChange={(e) => handleFpsChange(Number(e.target.value) as Fps)}
          className="field px-1.5 py-0.5 text-xs"
          aria-label="フレームレート"
        >
          {FPS_OPTIONS.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </label>

      <span className="tabular ml-auto hidden text-xs text-muted sm:inline">{cutCount} カット</span>
    </div>
  )
}
