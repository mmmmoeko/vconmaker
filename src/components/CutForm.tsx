import { useRef } from 'react'
import { DEFAULT_BG_COLOR, DEFAULT_TEXT_COLOR, MAX_REFS, type Cut, type CutContent, type Fps, type RefImage } from '../types'
import { useProjectStore } from '../store/projectStore'
import { fileToResizedDataUrl } from '../lib/image'
import { useResolvedImage } from '../lib/sharedImages'
import SwitchList from './SwitchList'

export default function CutForm({ cut, number, end, fps }: { cut: Cut; number: number; end: number; fps: Fps }) {
  const updateCut = useProjectStore((s) => s.updateCut)
  const copyPrevious = useProjectStore((s) => s.copyPrevious)
  const update = (patch: Partial<CutContent>) => updateCut(cut.id, patch)
  const common = { cut, number, end, fps }
  const empty = !cut.text && !cut.note && !cut.bgImage && cut.refs.length === 0

  return (
    <div className="fade-in space-y-3 border-t border-line bg-surface px-3 py-3">
      {number > 1 && (
        <button
          type="button"
          className="btn text-[11px]"
          onClick={() => {
            if (empty || window.confirm('このカットの内容を、前のカットの内容で置き換えますか？')) copyPrevious(cut.id)
          }}
        >
          前のカットの内容を使う
        </button>
      )}

      <Field label="背景">
        <BgEditor value={cut} onChange={update} />
        <SwitchList {...common} kind="bg" editor={(props) => <BgEditor {...props} />} />
      </Field>

      <Field label="文字色">
        <ColorInput
          label="メイン文字の色"
          value={cut.textColor}
          fallback={DEFAULT_TEXT_COLOR}
          onChange={(v) => update({ textColor: v })}
        />
      </Field>

      <Field label={`reference（最大 ${MAX_REFS} 枚）`}>
        <RefsEditor value={cut} onChange={update} label={`カット ${number}`} />
        <SwitchList {...common} kind="refs" editor={(props) => <RefsEditor {...props} />} />
      </Field>
    </div>
  )
}

type EditorProps = { value: Partial<CutContent>; onChange: (patch: Partial<CutContent>) => void }

async function toDataUrl(file: File): Promise<string | null> {
  try {
    return await fileToResizedDataUrl(file)
  } catch (e) {
    useProjectStore
      .getState()
      .toast('error', e instanceof Error ? e.message : `${file.name} を読み込めませんでした`)
    return null
  }
}

function BgEditor({ value, onChange }: EditorProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ColorInput
        label="背景色"
        value={value.bgColor ?? ''}
        fallback={DEFAULT_BG_COLOR}
        onChange={(v) => onChange({ bgColor: v })}
      />
      {value.bgImage ? (
        <div className="flex items-center gap-1.5">
          <Picture src={value.bgImage} className="h-9 w-16 rounded border border-line object-cover" />
          <button
            type="button"
            onClick={() => onChange({ bgImage: undefined })}
            className="text-[11px] text-muted underline underline-offset-2 hover:text-ink"
          >
            背景画像を外す
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => inputRef.current?.click()} className="btn text-[11px]">
          背景画像を選ぶ
        </button>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          const src = await toDataUrl(file)
          if (src) onChange({ bgImage: src })
        }}
      />
    </div>
  )
}

function RefsEditor({ value, onChange, label }: EditorProps & { label: string }) {
  const refs = value.refs ?? []
  // 画像の縮小を待つあいだに他の欄が変わっても、古い内容で上書きしない
  const latest = useRef(refs)
  latest.current = refs

  function setRef(index: number, patch: Partial<RefImage> | null) {
    const next = [...latest.current]
    if (patch === null) next.splice(index, 1)
    else if (next[index]) next[index] = { ...next[index], ...patch }
    else next.push({ src: patch.src ?? '', caption: patch.caption ?? '' })
    onChange({ refs: next.slice(0, MAX_REFS) })
  }

  return (
    <div className="grid grid-cols-2 gap-2">
      {Array.from({ length: MAX_REFS }, (_, i) => (
        <RefSlot
          key={i}
          index={i}
          label={label}
          value={refs[i]}
          onPick={async (file) => {
            const src = await toDataUrl(file)
            if (src) setRef(i, { src })
          }}
          onCaption={(caption) => setRef(i, { caption })}
          onRemove={() => setRef(i, null)}
        />
      ))}
    </div>
  )
}

function Picture({ src, className }: { src: string; className: string }) {
  const url = useResolvedImage(src)
  return url ? (
    <img src={url} alt="" className={className} />
  ) : (
    <span className={`${className} flex items-center justify-center text-[10px] text-muted`}>受信中…</span>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-[11px] font-bold text-ink-soft">{label}</div>
      {children}
    </div>
  )
}

export function ColorInput({
  label,
  value,
  fallback,
  onChange,
}: {
  label: string
  value: string
  fallback: string
  onChange: (v: string) => void
}) {
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="color"
        value={value || fallback}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        className="h-8 w-10 cursor-pointer rounded border border-line-strong bg-surface p-0.5"
      />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`${label}（コード）`}
        className="tabular field w-24 px-1.5 py-1 text-[11px]"
      />
      {value.toLowerCase() !== fallback && (
        <button
          type="button"
          onClick={() => onChange(fallback)}
          className="text-[11px] text-muted underline underline-offset-2 hover:text-ink"
        >
          既定に戻す
        </button>
      )}
    </div>
  )
}

function RefSlot({
  index,
  label,
  value,
  onPick,
  onCaption,
  onRemove,
}: {
  index: number
  label: string
  value: RefImage | undefined
  onPick: (file: File) => void
  onCaption: (caption: string) => void
  onRemove: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <div className="rounded-lg border border-line bg-subtle p-1.5">
      <div className="mb-1 flex items-center gap-1 text-[10px] text-muted">
        <span>ref {index + 1}</span>
        {value && (
          <button
            type="button"
            onClick={onRemove}
            className="ml-auto text-muted hover:text-danger"
            aria-label={`${label} の reference ${index + 1} を外す`}
            title="外す"
          >
            ✕
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'))
          if (file) onPick(file)
        }}
        className="block aspect-video w-full overflow-hidden rounded border border-dashed border-line-strong bg-surface transition hover:border-mint-600"
        title={value ? '画像を差し替える' : '画像を選ぶ'}
      >
        {value ? (
          <Picture src={value.src} className="h-full w-full object-cover" />
        ) : (
          <span className="text-[11px] text-muted">＋ 画像</span>
        )}
      </button>

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) onPick(file)
        }}
      />

      <input
        value={value?.caption ?? ''}
        onChange={(e) => onCaption(e.target.value)}
        disabled={!value}
        placeholder="説明テキスト"
        aria-label={`${label} の reference ${index + 1} の説明`}
        className="field mt-1 w-full px-1.5 py-1 text-[11px] disabled:bg-subtle disabled:opacity-60"
      />
    </div>
  )
}
