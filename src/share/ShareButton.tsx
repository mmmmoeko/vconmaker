import { useEffect, useState } from 'react'
import { useProjectStore } from '../store/projectStore'
import { useWorkspace } from '../store/persistence'
import { checkUrl, createCase, listCases, listProjects, resetCaseKey, type Case } from './api'
import { decodeInvite, encodeInvite } from './invite'
import {
  audioUnsupported,
  currentCase,
  imagesUnsupported,
  joinShared,
  loadConfig,
  rememberCase,
  shareCurrent,
  syncNow,
  updateConfig,
  useShareStore,
} from './session'

export default function ShareButton() {
  const [open, setOpen] = useState(false)
  const { roomId, status, error, members, sending, receiving, audio } = useShareStore()

  const label = !roomId
    ? '共有'
    : status === 'error'
      ? '共有：未接続'
      : status === 'syncing'
        ? '共有：送信中…'
        : audio
          ? `共有：楽曲を${audio.direction === 'sending' ? '送信' : '受信'}中 ${Math.round((audio.done / audio.total) * 100)}%`
        : sending
          ? `共有：画像を送信中 ${sending}枚`
          : receiving
            ? `共有：画像を受信中 ${receiving}枚`
            : `共有中${members.length ? `・${members.length + 1}人` : ''}`

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={error ?? '他の人と同じ作品を編集する'}
        className={`btn text-sm ${
          !roomId ? '' : status === 'error' ? 'border-danger text-danger' : 'border-mint-600 text-mint-700'
        }`}
      >
        {label}
      </button>
      {open && <ShareDialog onClose={() => setOpen(false)} />}
    </>
  )
}

function ShareDialog({ onClose }: { onClose: () => void }) {
  const sharing = useShareStore((s) => s.roomId !== null)

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/25" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="共有"
        className="card thin-scroll fade-in max-h-[90vh] w-[min(480px,92vw)] overflow-y-auto p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center">
          <h2 className="text-base font-bold">共有</h2>
          <button type="button" onClick={onClose} aria-label="閉じる" className="ml-auto text-muted hover:text-ink">
            ✕
          </button>
        </div>
        {sharing ? <Connected onClose={onClose} /> : <CasePanel onOpened={onClose} />}
        <p className="body-text mt-4 border-t border-line pt-3 text-xs leading-relaxed text-ink-soft">
          文字・▲と切り替えの位置・色・画像・楽曲・PROJECT 名・fps が自動で共有されます。
          楽曲を読み込み直すと、全員の楽曲が替わります。
        </p>
      </div>
    </div>
  )
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 通信中はボタンを止め、失敗したら理由を出す */
function useTask() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function run(task: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await task()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}

function InviteCode({ value }: { value: Case }) {
  const [copied, setCopied] = useState(false)
  const code = encodeInvite(value)
  return (
    <div>
      <p className="mb-0.5 text-xs text-ink-soft">「{value.name}」の招待コード</p>
      <div className="flex gap-2">
        <input
          readOnly
          value={code}
          onFocus={(e) => e.currentTarget.select()}
          aria-label={`${value.name} の招待コード`}
          className="tabular field min-w-0 flex-1 px-2 py-1.5 text-xs"
        />
        <button
          type="button"
          className="btn shrink-0 text-xs"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code)
              setCopied(true)
              window.setTimeout(() => setCopied(false), 2000)
            } catch {
              // コピーを許可していないブラウザでは、欄を選んで手でコピーしてもらう
            }
          }}
        >
          {copied ? 'コピーしました' : 'コピー'}
        </button>
      </div>
      <p className="body-text mt-1 text-[11px] text-muted">このコードを知っている人は、この案件を編集できます。</p>
    </div>
  )
}

/** 案件の中の作品を選ぶ */
function ProjectList({ value, onOpened }: { value: Case; onOpened: () => void }) {
  const roomId = useShareStore((s) => s.roomId)
  const editing = useWorkspace((s) => s.open !== null)
  const [projects, setProjects] = useState<{ id: string; title: string }[] | null>(null)
  const { busy, error, run } = useTask()
  const title = useProjectStore((s) => s.project.title)
  const cutCount = useProjectStore((s) => s.project.cuts.length)
  const { userName } = loadConfig()

  useEffect(() => {
    let cancelled = false
    void run(async () => {
      const list = await listProjects({ ...value, userName })
      if (!cancelled) setProjects(list)
    })
    return () => {
      cancelled = true
    }
    // 案件を選び直したときは key で作り直される
  }, [])

  const others = projects?.filter((p) => p.id !== roomId)

  return (
    <div className="space-y-2">
      {error && <p className="text-xs text-danger">{error}</p>}
      {!projects && !error && <p className="text-xs text-muted">作品を読み込んでいます…</p>}
      {others?.map((p) => (
        <button
          key={p.id}
          type="button"
          disabled={busy}
          className="btn block w-full text-left"
          onClick={() =>
            void run(async () => {
              await joinShared({ ...value, userName }, p.id)
              onOpened()
            })
          }
        >
          {p.title} を開く
        </button>
      ))}
      {others?.length === 0 && !editing && <p className="text-xs text-muted">まだ作品がありません</p>}
      {projects && !roomId && editing && (
        <button
          type="button"
          disabled={busy || cutCount === 0}
          className="btn-primary"
          onClick={() => void run(() => shareCurrent({ ...value, userName }))}
        >
          いまの「{title}」（{cutCount} カット）をこの案件で共有
        </button>
      )}
    </div>
  )
}

function Connected({ onClose }: { onClose: () => void }) {
  const { roomId, status, error, members, sending, receiving, imageError, audio, audioError } = useShareStore()
  const [switching, setSwitching] = useState(false)
  const current = currentCase()
  if (!current) return null

  return (
    <div className="space-y-4 text-sm">
      <div>
        <p className={status === 'error' ? 'text-danger' : 'text-mint-700'}>
          {status === 'error'
            ? `${error}。編集は手元に残っていて、つながったら送られます。`
            : status === 'syncing'
              ? '送信しています…'
              : '最新の状態です'}
        </p>
        <p className="mt-1 text-xs text-ink-soft" hidden={status === 'error'}>
          {members.length ? `いま開いている人：${members.map((m) => m.name).join('、')}` : 'ほかに開いている人はいません'}
        </p>
      </div>
      {imagesUnsupported() && (
        <p className="text-xs text-danger">
          画像はまだ共有されません。代表の人が Google 側の Code.gs を新しくすると、自動で共有されます。
        </p>
      )}
      {audioUnsupported() && (
        <p className="text-xs text-danger">
          楽曲はまだ共有されないので、それぞれ手元から読み込んでください。代表の人が Google 側の Code.gs
          を新しくすると、自動で共有されます。
        </p>
      )}
      {audio && (
        <p className="text-xs text-ink-soft">
          楽曲を{audio.direction === 'sending' ? '送信' : '受信'}中：{audio.done} / {audio.total}
          {audio.direction === 'sending' && '（終わるまでこのタブを閉じないでください）'}
        </p>
      )}
      {audioError && <p className="text-xs text-danger">楽曲を共有できていません：{audioError}。自動でやり直します。</p>}
      {(sending > 0 || receiving > 0) && (
        <p className="text-xs text-ink-soft">
          {sending > 0 && `画像を送信中：残り ${sending} 枚　`}
          {receiving > 0 && `画像を受信中：残り ${receiving} 枚`}
        </p>
      )}
      {imageError && <p className="text-xs text-danger">画像を共有できていません：{imageError}。自動でやり直します。</p>}
      {status !== 'error' && <InviteCode value={current} />}
      <div className="flex gap-2">
        <button type="button" className="btn text-sm" onClick={() => void syncNow()}>
          今すぐ同期
        </button>
        <button type="button" className="btn text-sm" onClick={() => setSwitching((v) => !v)}>
          案件の別の作品
        </button>
      </div>
      {switching && <ProjectList key={roomId} value={current} onOpened={onClose} />}
    </div>
  )
}

/** 案件への参加・管理。共有画面と、最初の一覧画面の両方で使う */
export function CasePanel({ onOpened }: { onOpened: () => void }) {
  const [config] = useState(loadConfig)
  const [userName, setUserName] = useState(config.userName)
  const [cases, setCases] = useState(config.cases)
  const [selected, setSelected] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [adminOpen, setAdminOpen] = useState(false)
  const cutCount = useProjectStore((s) => s.project.cuts.length)

  /** 誰の編集か相手に分かるよう、先に名前を決めてもらう */
  function requireName(): boolean {
    const name = userName.trim()
    if (!name) {
      setError('あなたの名前を入れてください')
      return false
    }
    updateConfig({ userName: name })
    setError(null)
    return true
  }

  function accept(e: React.FormEvent) {
    e.preventDefault()
    if (!requireName()) return
    const invite = decodeInvite(code)
    if (!invite) {
      setError('招待コードを読めません。先頭の vcon- から最後まで貼り付けてください')
      return
    }
    const problem = checkUrl(invite.url)
    if (problem) {
      setError('この招待コードの接続先は Google ではないため、使えません')
      return
    }
    setCases(rememberCase(invite))
    setSelected(invite.id)
    setCode('')
  }

  return (
    <div className="space-y-4 text-sm">
      <Input
        label="あなたの名前"
        value={userName}
        onChange={(v) => {
          setUserName(v)
          updateConfig({ userName: v.trim() })
        }}
      />

      {cases.length > 0 && (
        <div>
          <p className="mb-1 text-xs text-ink-soft">参加している案件</p>
          <ul className="space-y-1">
            {cases.map((c) => (
              <li key={c.id} className="rounded-lg border border-line">
                <div className="flex items-center">
                  <button
                    type="button"
                    aria-expanded={selected === c.id}
                    className="min-w-0 flex-1 truncate px-3 py-2 text-left hover:text-mint-700"
                    onClick={() => {
                      if (requireName()) setSelected(selected === c.id ? null : c.id)
                    }}
                  >
                    {selected === c.id ? '▾' : '▸'} {c.name}
                  </button>
                  <button
                    type="button"
                    className="px-3 text-xs text-muted hover:text-danger"
                    onClick={() => {
                      if (!window.confirm(`「${c.name}」を一覧から外しますか？ 戻すには招待コードが必要です。共有中のデータは消えません。`)) return
                      const next = cases.filter((x) => x.id !== c.id)
                      updateConfig({ cases: next })
                      setCases(next)
                    }}
                  >
                    外す
                  </button>
                </div>
                {selected === c.id && (
                  <div className="border-t border-line p-3">
                    <ProjectList key={c.id + c.key} value={c} onOpened={onOpened} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <form onSubmit={accept} className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Input label="招待コードで参加" value={code} onChange={setCode} placeholder="vcon-…" />
        </div>
        <button type="submit" className="btn shrink-0" disabled={!code.trim()}>
          参加
        </button>
      </form>

      {error && <p className="text-xs text-danger">{error}</p>}

      <div className="border-t border-line pt-3">
        <button
          type="button"
          aria-expanded={adminOpen}
          className="text-xs text-ink-soft hover:text-ink"
          onClick={() => setAdminOpen((v) => !v)}
        >
          {adminOpen ? '▾' : '▸'} 代表の人：案件を作る・管理する
        </button>
        {adminOpen && (
          <AdminPanel
            requireName={requireName}
            onCases={setCases}
            onCreated={async (made) => {
              // 続けて共有まで済ませる。成功すると画面が「共有中」に変わり、招待コードが出る
              if (cutCount > 0) await shareCurrent({ ...made, userName: loadConfig().userName })
            }}
          />
        )}
      </div>
    </div>
  )
}

/** 代表の接続先。一度つながれば控えておき、次からは入力を省く */
export function useAdmin() {
  const [url, setUrl] = useState(() => loadConfig().adminUrl)
  const [adminToken, setAdminToken] = useState(() => loadConfig().adminToken)
  const [remember, setRemember] = useState(true)
  const admin = { url: url.trim(), adminToken: adminToken.trim() }
  return {
    admin,
    problem: () => checkUrl(admin.url) ?? (admin.adminToken ? null : '代表用の合言葉を入れてください'),
    /** つながったあとに呼ぶ */
    save: () => updateConfig({ adminUrl: admin.url, adminToken: remember ? admin.adminToken : '' }),
    fields: (
      <>
        <Input label="ウェブアプリ URL" value={url} onChange={setUrl} placeholder="https://script.google.com/macros/s/…/exec" />
        <Input label="代表用の合言葉" type="password" value={adminToken} onChange={setAdminToken} />
        <label className="flex items-center gap-2 text-xs text-ink-soft">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          合言葉をこのブラウザに覚えておく（次から入力不要）
        </label>
      </>
    ),
  }
}

function AdminPanel({
  requireName,
  onCases,
  onCreated,
}: {
  requireName: () => boolean
  onCases: (cases: Case[]) => void
  onCreated: (made: Case) => Promise<void>
}) {
  const { admin, problem: findProblem, save, fields } = useAdmin()
  const [caseName, setCaseName] = useState('')
  const [managed, setManaged] = useState<Case[] | null>(null)
  const [shown, setShown] = useState<string | null>(null)
  const { busy, error, setError, run } = useTask()
  const title = useProjectStore((s) => s.project.title)
  const cutCount = useProjectStore((s) => s.project.cuts.length)

  function connect(e: React.FormEvent) {
    e.preventDefault()
    const problem = findProblem()
    if (problem) {
      setError(problem)
      return
    }
    void run(async () => {
      setManaged(await listCases(admin))
      save()
    })
  }

  function create(e: React.FormEvent) {
    e.preventDefault()
    if (!requireName()) return
    void run(async () => {
      const made = await createCase(admin, caseName.trim())
      onCases(rememberCase(made))
      setManaged((list) => [...(list ?? []), made])
      setCaseName('')
      setShown(made.id)
      await onCreated(made)
    })
  }

  if (!managed) {
    return (
      <form onSubmit={connect} className="mt-2 space-y-2">
        {fields}
        {error && <p className="text-xs text-danger">{error}</p>}
        <button type="submit" className="btn" disabled={busy}>
          {busy ? '接続しています…' : '接続'}
        </button>
      </form>
    )
  }

  return (
    <div className="mt-2 space-y-3">
      <form onSubmit={create} className="space-y-2">
        <Input label="新しい案件の名前" value={caseName} onChange={setCaseName} />
        <button type="submit" className="btn-primary" disabled={busy || !caseName.trim()}>
          {busy ? '作っています…' : cutCount > 0 ? `案件を作って「${title}」を共有` : '案件を作る'}
        </button>
      </form>
      {error && <p className="text-xs text-danger">{error}</p>}
      {managed.length > 0 && (
        <ul className="space-y-1">
          {managed.map((c) => (
            <li key={c.id} className="space-y-2 rounded-lg border border-line px-3 py-2">
              <div className="flex items-center gap-3 text-xs">
                <span className="min-w-0 flex-1 truncate text-sm">{c.name}</span>
                <button
                  type="button"
                  className="text-ink-soft underline underline-offset-2 hover:text-ink"
                  onClick={() => {
                    setShown(shown === c.id ? null : c.id)
                    onCases(rememberCase(c))
                  }}
                >
                  招待コード
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="text-ink-soft underline underline-offset-2 hover:text-danger"
                  onClick={() => {
                    if (!window.confirm(`「${c.name}」の招待コードを作り直しますか？ 今のコードはすぐに使えなくなり、参加中の人も新しいコードを入れるまで同期できません。`)) return
                    void run(async () => {
                      const renewed = await resetCaseKey(admin, c.id)
                      setManaged((list) => list?.map((x) => (x.id === c.id ? renewed : x)) ?? null)
                      onCases(rememberCase(renewed))
                      setShown(c.id)
                    })
                  }}
                >
                  作り直す
                </button>
              </div>
              {shown === c.id && <InviteCode value={c} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function Input({
  label,
  value,
  onChange,
  ...rest
}: {
  label: string
  value: string
  onChange: (v: string) => void
  type?: string
  autoFocus?: boolean
  placeholder?: string
}) {
  return (
    <label className="block">
      <span className="text-xs text-ink-soft">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        className="field mt-0.5 w-full px-2 py-1.5 text-sm"
        {...rest}
      />
    </label>
  )
}
