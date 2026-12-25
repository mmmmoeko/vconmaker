import { useEffect, useState } from 'react'
import TopBar from './components/TopBar'
import CutList from './components/CutList'
import PreviewPane from './components/PreviewPane'
import TransportBar from './components/TransportBar'
import WaveformTrack from './components/WaveformTrack'
import { redoProject, undoProject, useProjectStore } from './store/projectStore'
import StartScreen from './components/StartScreen'
import { usePersistence, useWorkspace } from './store/persistence'
import { engine } from './audio/engine'
import { openAnyFile } from './lib/openFile'

export default function App() {
  usePersistence()
  const dragging = useWindowFileDrop()
  const ready = useWorkspace((s) => s.ready)
  const editing = useWorkspace((s) => s.open !== null)

  return (
    <div className="flex h-full flex-col bg-app">
      {ready && (editing ? <Editor /> : <StartScreen />)}
      <Toasts />
      {dragging && (
        <div className="pointer-events-none fixed inset-3 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-mint-600 bg-white/80 text-lg font-bold text-mint-700">
          ドロップして読み込む（楽曲ファイル / .vcon.zip / .vcon.json）
        </div>
      )}
    </div>
  )
}

function Editor() {
  useKeyboardShortcuts()
  return (
    <>
      <TopBar />
      <main className="flex min-h-0 flex-1">
        <CutList />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <PreviewPane />
          <TransportBar />
          <WaveformTrack />
        </div>
      </main>
      <ExportOverlay />
      <HelpHint />
    </>
  )
}

/** テキスト入力中はショートカットを効かせない */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function useKeyboardShortcuts() {
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // ⌘Z / ⇧⌘Z。入力欄の中ではブラウザ標準の取り消しに任せる
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        if (isTypingTarget(e.target)) return
        e.preventDefault()
        if (e.shiftKey) redoProject()
        else undoProject()
        return
      }
      if (e.metaKey || e.ctrlKey || isTypingTarget(e.target)) return
      const store = useProjectStore.getState()
      const cuts = store.project.cuts

      switch (e.key) {
        case ' ': {
          e.preventDefault()
          engine.toggle()
          break
        }
        case 'n':
        case 'N': {
          e.preventDefault()
          store.addCutAt(engine.getTime())
          break
        }
        case 'ArrowLeft':
        case 'ArrowRight': {
          e.preventDefault()
          const step = (e.shiftKey ? 5 : 1) * (e.key === 'ArrowRight' ? 1 : -1)
          engine.seek(engine.getTime() + step)
          break
        }
        case 'ArrowUp':
        case 'ArrowDown': {
          if (cuts.length === 0) return
          e.preventDefault()
          const current = store.selectedId ? cuts.findIndex((c) => c.id === store.selectedId) : -1
          const t = engine.getTime()
          let target: number
          if (current >= 0) {
            target = current + (e.key === 'ArrowDown' ? 1 : -1)
          } else {
            // 未選択なら再生位置から見て前後のカットへ
            target = e.key === 'ArrowDown' ? cuts.findIndex((c) => c.start > t) : -1
            if (target < 0 && e.key === 'ArrowDown') target = cuts.length - 1
            if (e.key === 'ArrowUp') {
              for (let i = cuts.length - 1; i >= 0; i--) {
                if (cuts[i].start < t) {
                  target = i
                  break
                }
              }
              if (target < 0) target = 0
            }
          }
          const clamped = Math.min(cuts.length - 1, Math.max(0, target))
          store.selectCut(cuts[clamped].id)
          engine.seek(cuts[clamped].start)
          break
        }
        case 'Delete':
        case 'Backspace': {
          if (!store.selectedId) return
          e.preventDefault()
          store.removeCut(store.selectedId)
          break
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}

/** ウィンドウにファイルを落としたら、音源かプロジェクトかを判別して読み込む */
function useWindowFileDrop(): boolean {
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    // dragenter / dragleave は子要素をまたぐたびに飛んでくるので、深さを数えてちらつきを防ぐ
    let depth = 0
    const isFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files')

    function onDragEnter(e: DragEvent) {
      if (!isFiles(e)) return
      depth += 1
      setDragging(true)
    }
    function onDragLeave(e: DragEvent) {
      if (!isFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    function onDragOver(e: DragEvent) {
      if (isFiles(e)) e.preventDefault()
    }
    async function onDrop(e: DragEvent) {
      depth = 0
      setDragging(false)
      const file = e.dataTransfer?.files?.[0]
      if (!file) return
      e.preventDefault()
      await openAnyFile(file)
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  return dragging
}

function ExportOverlay() {
  const exportState = useProjectStore((s) => s.exportState)
  if (!exportState?.running) return null
  const percent = Math.round(exportState.progress * 100)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/25">
      <div className="card w-[min(420px,90vw)] p-5 shadow-lg">
        <p className="mb-1 text-sm font-bold">MP4 を書き出しています</p>
        <p className="mb-3 text-xs text-muted">{exportState.label}</p>
        <div className="h-2 overflow-hidden rounded-full bg-line">
          <div
            className="h-full rounded-full bg-mint transition-[width] duration-200"
            style={{ width: `${percent}%` }}
          />
        </div>
        <p className="tabular mt-2 text-right text-xs text-muted">{percent}%</p>
      </div>
    </div>
  )
}

function Toasts() {
  const toasts = useProjectStore((s) => s.toasts)
  const dismiss = useProjectStore((s) => s.dismissToast)

  useEffect(() => {
    if (toasts.length === 0) return
    const timers = toasts.map((t) => window.setTimeout(() => dismiss(t.id), 7000))
    return () => timers.forEach(window.clearTimeout)
  }, [toasts, dismiss])

  if (toasts.length === 0) return null

  return (
    <div className="pointer-events-none fixed bottom-4 left-1/2 z-50 flex w-[min(560px,92vw)] -translate-x-1/2 flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`fade-in pointer-events-auto flex items-start gap-3 rounded-lg border px-3 py-2 text-sm shadow-md ${
            t.kind === 'error'
              ? 'border-danger/40 bg-[#fdf1f0] text-[#8a3a33]'
              : t.kind === 'warn'
                ? 'border-amber-300 bg-amber-50 text-amber-900'
                : 'border-mint-100 bg-mint-50 text-mint-700'
          }`}
        >
          <span className="flex-1">{t.message}</span>
          <button type="button" onClick={() => dismiss(t.id)} className="shrink-0 opacity-60 hover:opacity-100">
            ✕
          </button>
        </div>
      ))}
    </div>
  )
}

const SHORTCUTS: [string, string][] = [
  ['Space', '再生 / 一時停止'],
  ['N', '再生位置に ▲ を打つ'],
  ['← →', '1秒シーク（Shift で 5秒）'],
  ['↑ ↓', '前 / 次のカットへ'],
  ['Delete', '選択中のカットを削除'],
  ['⌘Z / ⇧⌘Z', '取り消し / やり直し'],
  ['Alt + ドラッグ', '▲ をフレーム単位で動かす'],
  ['ダブルクリック', '波形上にカットを追加'],
]

function HelpHint() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="fixed right-3 bottom-3 z-40 h-7 w-7 rounded-full border border-line-strong bg-surface text-xs text-muted shadow-sm transition hover:text-ink"
        title="ショートカット"
        aria-label="ショートカット一覧"
      >
        ?
      </button>
      {open && (
        <div className="card fade-in fixed right-3 bottom-12 z-40 w-80 p-3 text-xs shadow-lg">
          <p className="mb-2 font-bold">ショートカット</p>
          <dl className="space-y-1">
            {SHORTCUTS.map(([key, desc]) => (
              <div key={key} className="flex gap-2">
                <dt className="w-28 shrink-0 font-bold text-mint-700">{key}</dt>
                <dd className="text-ink-soft">{desc}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 border-t border-line pt-2 leading-relaxed text-ink-soft">
            同じ作品を一緒に編集するときは <b>共有</b> を使います。画像や楽曲ごと渡すときは
            <b>プロジェクトを書き出す</b> で作った zip を送ります。
          </p>
        </div>
      )}
    </>
  )
}
