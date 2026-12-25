import { useRef } from 'react'
import { DEFAULT_BG_COLOR, DEFAULT_TEXT_COLOR, MAX_REFS, type Cut, type RefImage } from '../types'
import { useProjectStore } from '../store/projectStore'
import { fileToResizedDataUrl } from '../lib/image'
import { useResolvedImage } from '../lib/sharedImages'

export default function CutForm({ cut, number }: { cut: Cut; number: number }) {
  const updateCut = useProjectStore((s) => s.updateCut)
  const toast = useProjectStore((s) => s.toast)
  const bgInputRef = useRef<HTMLInputElement>(null)

  async function toDataUrl(file: File): Promise<string | null> {
    try {
      return await fileToResizedDataUrl(file)
    } catch (e) {
      toast('error', e instanceof Error ? e.message : `${file.name} を読み込めませんでした`)
      return null
    }
  }

  function setRef(index: number, patch: Partial<RefImage> | null) {
    const refs = [...cut.refs]
    if (patch === null) refs.splice(index, 1)
    else if (refs[index]) refs[index] = { ...refs[index], ...patch }
    else refs.push({ src: patch.src ?? '', caption: patch.caption ?? '' })
    updateCut(cut.id, { refs: refs.slice(0, MAX_REFS) })
  }

  return (
    <div className="fade-in space-y-3 border-t border-line bg-surface px-3 py-3">
      <Field label="背景">
        <div className="flex flex-wrap items-center gap-2">
          <ColorInput
            label="背景色"
            value={cut.bgColor}
            fallback={DEFAULT_BG_COLOR}
            onChange={(v) => updateCut(cut.id, { bgColor: v })}
          />
          {cut.bgImage ? (
            <div className="flex items-center gap-1.5">
              <Picture src={cut.bgImage} className="h-9 w-16 rounded border border-line object-cover" />
              <button
                type="button"
                onClick={() => updateCut(cut.id, { bgImage: undefined })}
                className="text-[11px] text-muted underline underline-offset-2 hover:text-ink"
              >
                背景画像を外す
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => bgInputRef.current?.click()} className="btn text-[11px]">
              背景画像を選ぶ
            </button>
          )}
          <input
            ref={bgInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              const src = await toDataUrl(file)
              if (src) updateCut(cut.id, { bgImage: src })
            }}
          />
        </div>
      </Field>

      <Field label="文字色">
        <ColorInput
          label="メイン文字の色"
          value={cut.textColor}
          fallback={DEFAULT_TEXT_COLOR}
          onChange={(v) => updateCut(cut.id, { textColor: v })}
        />
      </Field>

      <Field label={`reference（最大 ${MAX_REFS} 枚）`}>
        <div className="grid grid-cols-2 gap-2">
          {Array.from({ length: MAX_REFS }, (_, i) => (
            <RefSlot
              key={i}
              index={i}
              cutNumber={number}
              value={cut.refs[i]}
              onPick={async (file) => {
                const src = await toDataUrl(file)
                if (src) setRef(i, { src })
              }}
              onCaption={(caption) => setRef(i, { caption })}
              onRemove={() => setRef(i, null)}
            />
          ))}
        </div>
      </Field>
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

function ColorInput({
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
  cutNumber,
  value,
  onPick,
  onCaption,
  onRemove,
}: {
  index: number
  cutNumber: number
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
            aria-label={`カット ${cutNumber} の reference ${index + 1} を外す`}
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
        aria-label={`カット ${cutNumber} の reference ${index + 1} の説明`}
        className="field mt-1 w-full px-1.5 py-1 text-[11px] disabled:bg-subtle disabled:opacity-60"
      />
    </div>
  )
}
