import { useEffect, useState } from 'react'
import { ACCEPT_AUDIO, isAudioFile, pickFile, pickProject } from '../lib/openFile'
import { createCase } from '../share/api'
import { CasePanel, Input, useAdmin } from '../share/ShareButton'
import { loadConfig, rememberCase, updateConfig } from '../share/session'
import { deleteSaved, listSaved, useWorkspace, type SavedEntry } from '../store/persistence'
import { useProjectStore } from '../store/projectStore'
import { createProject, openSaved } from '../store/workspace'

/** 最初の画面。新しく作る・続きを開く・招待コードで参加する、のどれかから始める */
export default function StartScreen() {
  const draft = useWorkspace((s) => s.draft)
  const [saved, setSaved] = useState<SavedEntry[] | null>(null)
  const [opening, setOpening] = useState(false)
  const toast = useProjectStore((s) => s.toast)

  useEffect(() => {
    void listSaved().then(setSaved)
  }, [])

  async function open(entry: SavedEntry) {
    setOpening(true)
    try {
      await openSaved(entry.slot)
    } catch (e) {
      toast('error', e instanceof Error ? e.message : String(e))
    } finally {
      setOpening(false)
    }
  }

  async function remove(entry: SavedEntry) {
    const message =
      entry.slot.kind === 'room'
        ? `「${entry.title}」を一覧から外しますか？ まだ送れていない編集と、このパソコンにある楽曲の控えは消えます。共有中の内容は残り、案件からまた開けます。`
        : `「${entry.title}」を削除しますか？ 画像と楽曲も消え、元に戻せません。`
    if (!window.confirm(message)) return
    await deleteSaved(entry.slot)
    setSaved(await listSaved())
  }

  return (
    <div className="thin-scroll min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-6 py-10">
        <h1 className="text-3xl leading-none font-extrabold tracking-tight text-mint-700">Vコンメーカー</h1>

        <div className="mt-8 grid items-start gap-6 lg:grid-cols-[1fr_340px]">
          <section>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-primary px-5 py-2.5 text-base"
                onClick={() => useWorkspace.setState({ draft: { audio: null } })}
              >
                ＋ 新しいプロジェクト
              </button>
              <button type="button" className="btn py-2.5 text-sm" onClick={() => void pickProject()}>
                ファイルから開く
              </button>
            </div>

            <h2 className="mt-8 mb-2 text-sm font-bold">プロジェクト</h2>
            {saved?.length === 0 && (
              <p className="body-text rounded-xl border border-dashed border-line-strong px-4 py-10 text-center text-sm text-muted">
                まだプロジェクトがありません。
                <br />
                楽曲ファイルをここにドロップしても始められます。
              </p>
            )}
            <ul className="space-y-2">
              {saved?.map((entry) => (
                <li key={`${entry.slot.kind}:${entry.slot.id}`} className="card flex items-center hover:border-mint-600">
                  <button
                    type="button"
                    disabled={opening}
                    onClick={() => void open(entry)}
                    className="min-w-0 flex-1 px-4 py-3 text-left"
                  >
                    <span className="block truncate text-base">{entry.title || '名称未設定'}</span>
                    <span className="body-text mt-0.5 block text-xs text-muted">
                      {entry.cuts} カット
                      {entry.updatedAt > 0 && ` ・ ${formatDate(entry.updatedAt)}`}
                      {entry.slot.kind === 'room' && (
                        <span className="ml-2 rounded bg-mint-50 px-1.5 py-0.5 text-mint-700">
                          共有：{entry.slot.caseName}
                        </span>
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={opening}
                    onClick={() => void remove(entry)}
                    className="px-4 py-3 text-xs text-muted hover:text-danger"
                  >
                    {entry.slot.kind === 'room' ? '外す' : '削除'}
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="card p-4">
            <h2 className="mb-3 text-sm font-bold">ほかの人と作る</h2>
            <CasePanel onOpened={() => {}} />
          </section>
        </div>
      </div>
      {draft && <CreateDialog droppedAudio={draft.audio} />}
    </div>
  )
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function CreateDialog({ droppedAudio }: { droppedAudio: File | null }) {
  const [title, setTitle] = useState('')
  const [audio, setAudio] = useState(droppedAudio)
  const [shared, setShared] = useState(false)
  const [userName, setUserName] = useState(() => loadConfig().userName)
  const [cases] = useState(() => loadConfig().cases)
  // 空なら、案件を新しく作る。代表でない人は、参加している案件から選ぶ
  const [caseId, setCaseId] = useState(() => (loadConfig().adminToken ? '' : (loadConfig().cases[0]?.id ?? '')))
  const { admin, problem, save, fields } = useAdmin()
  const [askAdmin, setAskAdmin] = useState(() => !loadConfig().adminToken)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = () => useWorkspace.setState({ draft: null })

  // 開いたあとに楽曲を落とされた場合
  useEffect(() => {
    if (droppedAudio) setAudio(droppedAudio)
  }, [droppedAudio])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const name = title.trim() || audio?.name.replace(/\.[^.]+$/, '') || '名称未設定'

  async function submit() {
    let target = shared ? cases.find((c) => c.id === caseId) : undefined
    if (shared) {
      if (!userName.trim()) return setError('あなたの名前を入れてください')
      // 曲が無いまま共有すると、それぞれが曲を読み込んだときに最初のカットが人数分できてしまう
      if (!audio) return setError('ほかの人と作るときは、先に楽曲を選んでください')
    }
    setError(null)
    if (shared && !target) {
      const wrong = problem()
      if (wrong) {
        setAskAdmin(true)
        return setError(wrong)
      }
      setBusy(true)
      try {
        target = await createCase(admin, name)
        rememberCase(target)
        save()
      } catch (e) {
        setAskAdmin(true)
        setBusy(false)
        return setError(e instanceof Error ? e.message : String(e))
      }
    }
    setBusy(true)
    await createProject(name, audio, target ? { ...target, userName: userName.trim() } : null)
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink/25">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="新しいプロジェクト"
        className="card thin-scroll fade-in max-h-[90vh] w-[min(480px,92vw)] space-y-4 overflow-y-auto p-5 text-sm shadow-lg"
      >
        <div className="flex items-center">
          <h2 className="text-base font-bold">新しいプロジェクト</h2>
          <button type="button" onClick={close} aria-label="閉じる" className="ml-auto text-muted hover:text-ink">
            ✕
          </button>
        </div>

        <Input
          label="プロジェクト名"
          value={title}
          onChange={setTitle}
          placeholder={audio ? audio.name.replace(/\.[^.]+$/, '') : '例）春のMV'}
          autoFocus
        />

        <div>
          <p className="text-xs text-ink-soft">楽曲</p>
          <button
            type="button"
            onClick={async () => {
              const file = await pickFile(ACCEPT_AUDIO)
              if (!file) return
              if (isAudioFile(file)) setAudio(file)
              else setError(`${file.name} は楽曲ファイルではありません`)
            }}
            className="mt-0.5 w-full truncate rounded-lg border border-dashed border-line-strong px-3 py-4 hover:border-mint-600"
          >
            {audio ? `♪ ${audio.name}` : '楽曲ファイルを選ぶ（ドロップでも可）'}
          </button>
          {!audio && <p className="body-text mt-1 text-xs text-muted">あとから読み込むこともできます。</p>}
        </div>

        <fieldset>
          <legend className="mb-1 text-xs text-ink-soft">だれと作りますか</legend>
          <div className="grid grid-cols-2 gap-2">
            {[
              { value: false, label: '自分だけ' },
              { value: true, label: 'ほかの人と' },
            ].map((o) => (
              <label
                key={o.label}
                className={`cursor-pointer rounded-lg border px-3 py-2 text-center focus-within:ring-2 focus-within:ring-mint ${
                  shared === o.value ? 'border-mint-600 bg-mint-50 text-mint-700' : 'border-line-strong'
                }`}
              >
                <input
                  type="radio"
                  name="who"
                  className="sr-only"
                  checked={shared === o.value}
                  onChange={() => {
                    setShared(o.value)
                    setError(null)
                  }}
                />
                {o.label}
              </label>
            ))}
          </div>
          {!shared && <p className="body-text mt-1 text-xs text-muted">あとから共有に変えることもできます。</p>}
        </fieldset>

        {shared && (
          <div className="space-y-3 rounded-lg bg-subtle p-3">
            <Input
              label="あなたの名前"
              value={userName}
              onChange={(v) => {
                setUserName(v)
                updateConfig({ userName: v.trim() })
              }}
            />
            {cases.length > 0 && (
              <label className="block">
                <span className="text-xs text-ink-soft">案件</span>
                <select
                  value={caseId}
                  onChange={(e) => setCaseId(e.target.value)}
                  className="field mt-0.5 w-full px-2 py-1.5 text-sm"
                >
                  <option value="">新しい案件を作る</option>
                  {cases.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!caseId && (
              <>
                <p className="body-text text-xs text-muted">
                  案件「{name}」を自動で作ります。招待コードは、始めたあと右上の「共有中」からコピーできます。
                </p>
                {askAdmin && (
                  <div className="space-y-2 border-t border-line pt-3">
                    <p className="body-text text-xs text-ink-soft">
                      代表の人だけ、最初に1回入力してください。招待コードをもらった人は、この画面を閉じて「招待コードで参加」から入れます。
                    </p>
                    {fields}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {error && <p className="text-xs text-danger">{error}</p>}

        <button type="button" disabled={busy} onClick={() => void submit()} className="btn-primary w-full py-2.5 text-base">
          {busy ? '作っています…' : 'はじめる'}
        </button>
      </div>
    </div>
  )
}
