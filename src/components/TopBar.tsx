import { useState } from 'react'
import { useProjectStore } from '../store/projectStore'
import { exportScriptCsv, safeFileName } from '../lib/projectFile'
import { exportProjectPackage, PACKAGE_EXT } from '../lib/projectPackage'
import { exportAfterEffects } from '../lib/exportAfterEffects'
import { exportMp4 } from '../lib/exportVideo'
import { chooseSaveDestination } from '../lib/saveFile'
import { countMissingImages } from '../lib/sharedImages'
import { pickProject } from '../lib/openFile'
import { goHome } from '../store/workspace'
import ShareButton from '../share/ShareButton'

/**
 * ヘッダーは「プロジェクトに名前を付けて、書き出す」だけの場所。
 * fps と楽曲は再生まわり（TransportBar）に置いてある。
 */
export default function TopBar() {
  const title = useProjectStore((s) => s.project.title)
  const setTitle = useProjectStore((s) => s.setTitle)
  const hasAudioBlob = useProjectStore((s) => Boolean(s.audioBlob))
  const cutCount = useProjectStore((s) => s.project.cuts.length)
  const exportState = useProjectStore((s) => s.exportState)

  const exporting = Boolean(exportState?.running)
  const [menuOpen, setMenuOpen] = useState(false)
  const [packaging, setPackaging] = useState(false)
  const [leaving, setLeaving] = useState(false)

  async function handleExportMp4() {
    const store = useProjectStore.getState()
    const blob = store.audioBlob
    if (!blob) {
      store.toast('error', '楽曲を読み込んでから書き出してください')
      return
    }

    if (!confirmMissingImages()) return

    // いきなり書き出しを始めず、まず保存先を決めてもらう（キャンセルなら何もしない）
    const dest = await chooseSaveDestination(
      safeFileName(store.project.title) + '.mp4',
      'MP4 動画',
      'video/mp4',
      '.mp4',
    )
    if (dest === null) return

    store.setExportState({ running: true, progress: 0, label: '準備しています…' })
    try {
      await exportMp4(
        store.project,
        blob,
        (progress, label) => store.setExportState({ running: true, progress, label }),
        dest === 'download' ? undefined : (b) => dest.write(b),
      )
      store.toast('info', 'MP4 を書き出しました')
    } catch (e) {
      store.toast('error', e instanceof Error ? e.message : 'MP4 の書き出しに失敗しました')
    } finally {
      store.setExportState(null)
    }
  }

  async function handleExportPackage() {
    const store = useProjectStore.getState()
    setMenuOpen(false)
    if (!confirmMissingImages()) return
    setPackaging(true)
    try {
      await exportProjectPackage(store.project, store.audioBlob)
      store.toast(
        'info',
        store.audioBlob
          ? 'プロジェクトを書き出しました。この zip 1つを渡せば、相手はそのまま編集できます。'
          : 'プロジェクトを書き出しました（楽曲は未読み込みなので含まれていません）',
      )
    } catch (e) {
      store.toast('error', e instanceof Error ? e.message : 'プロジェクトの書き出しに失敗しました')
    } finally {
      setPackaging(false)
    }
  }

  async function handleExportAfterEffects() {
    const store = useProjectStore.getState()
    setMenuOpen(false)
    if (!confirmMissingImages()) return
    setPackaging(true)
    try {
      await exportAfterEffects(store.project, store.audioBlob)
      store.toast(
        'info',
        'zip を展開して、After Effects の「ファイル > スクリプト > スクリプトファイルを実行」で中の .jsx を選ぶと、aep ができます。' +
          (store.audioBlob ? '' : '（楽曲は未読み込みなので含まれていません）'),
      )
    } catch (e) {
      store.toast('error', e instanceof Error ? e.message : 'After Effects 用の書き出しに失敗しました')
    } finally {
      setPackaging(false)
    }
  }

  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-4 py-2.5">
      <button
        type="button"
        disabled={leaving}
        onClick={() => {
          setLeaving(true)
          void goHome().finally(() => setLeaving(false))
        }}
        className="btn text-sm"
        title="保存して、プロジェクト一覧に戻る"
      >
        {leaving ? '保存しています…' : '← 一覧'}
      </button>

      <label className="flex items-center gap-1.5">
        <span className="text-[11px] text-muted">PROJECT</span>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          aria-label="PROJECT 名"
          placeholder="プロジェクト名"
          className="field w-52 px-2 py-1 text-sm font-bold"
        />
      </label>

      <div className="ml-auto flex items-center gap-1.5">
        <ShareButton />
        <button
          type="button"
          onClick={() => void handleExportMp4()}
          disabled={cutCount === 0 || !hasAudioBlob || exporting}
          className="btn-primary text-sm"
          title="保存先を選んでから、Vコンを MP4 として書き出す（楽曲入り）"
        >
          {exporting ? `書き出し中 ${Math.round((exportState?.progress ?? 0) * 100)}%` : 'MP4 を書き出す'}
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="btn text-sm"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            ファイル ▾
          </button>
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
              <div
                role="menu"
                className="card fade-in absolute top-full right-0 z-50 mt-1 w-64 p-1 shadow-lg"
              >
                <MenuItem
                  onClick={() => void handleExportPackage()}
                  disabled={cutCount === 0 || packaging}
                  hint={`${PACKAGE_EXT}（楽曲・画像入り）`}
                >
                  {packaging ? 'まとめています…' : 'プロジェクトを書き出す'}
                </MenuItem>
                <MenuItem
                  onClick={() => void handleExportAfterEffects()}
                  disabled={cutCount === 0 || packaging}
                  hint="aep を作る zip"
                >
                  After Effects 用に書き出す
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    setMenuOpen(false)
                    void pickProject()
                  }}
                  hint="zip / json / 楽曲ファイル"
                >
                  開く…
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    setMenuOpen(false)
                    exportScriptCsv(useProjectStore.getState().project)
                  }}
                  disabled={cutCount === 0}
                  hint="タイムコード・メイン・メモ"
                >
                  台本を CSV で書き出す
                </MenuItem>
                <div className="mx-1 my-1 border-t border-line" />
                <MenuItem
                  onClick={() => {
                    setMenuOpen(false)
                    void goHome(true)
                  }}
                >
                  新しいプロジェクト…
                </MenuItem>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  )
}

/** 共有の画像がそろわないまま書き出して、抜けに気づかないのを防ぐ */
function confirmMissingImages(): boolean {
  const missing = countMissingImages(useProjectStore.getState().project)
  return (
    missing === 0 ||
    window.confirm(`まだ届いていない画像が ${missing} 枚あります。画像が抜けたまま書き出しますか？`)
  )
}

function MenuItem({
  children,
  hint,
  disabled,
  onClick,
}: {
  children: React.ReactNode
  hint?: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition hover:bg-subtle disabled:opacity-40 disabled:hover:bg-transparent"
    >
      <span className="whitespace-nowrap">{children}</span>
      {hint && <span className="body-text ml-auto truncate text-[10px] text-muted">{hint}</span>}
    </button>
  )
}
