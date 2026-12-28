import {
  DEFAULT_BG_COLOR,
  DEFAULT_FPS,
  DEFAULT_TEXT_COLOR,
  FPS_OPTIONS,
  LEGACY_VERSIONS,
  MAX_REFS,
  PROJECT_VERSION,
  type Cut,
  type Fps,
  type Project,
  type RefImage,
  type Switch,
} from '../types'
import { newId } from './id'
import { SWITCH_KINDS, isInside, pickContent, sortSwitches } from './switches'
import { formatTimecode } from './time'

/**
 * 共有は「.vcon.json ＋ 音源ファイル」を相手に渡す運用。
 * 画像は data URL として JSON に埋め込むが、音源は現実的なサイズにならないので含めない。
 */
export const PROJECT_EXT = '.vcon.json'

export function safeFileName(title: string): string {
  return title.trim().replace(/[\\/:*?"<>|]/g, '_') || 'vcon'
}

export function download(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Safari が読み終わる前に revoke すると落ちるので、少し待ってから解放する
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function exportProjectFile(project: Project) {
  const json = JSON.stringify(project, null, 2)
  download(new Blob([json], { type: 'application/json' }), safeFileName(project.title) + PROJECT_EXT)
}

/** カンマ・引用符・改行を含むセルは CSV の作法どおりクォートする */
function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** 台本の CSV。タイムコード・メインテキスト・メモテキストの3項目 */
export function buildScriptCsv(project: Project): string {
  const rows: string[][] = [['#', 'タイムコード', 'メインテキスト', 'メモテキスト']]
  project.cuts.forEach((cut, i) => {
    rows.push([String(i + 1), formatTimecode(cut.start, project.fps), cut.text, cut.note])
    // 文字の切り替えは番号なしの行にする。変わらない欄は空、消えるときは（なし）
    const end = project.cuts[i + 1]?.start ?? Infinity
    const changes = (cut.switches ?? []).filter(
      (s) => (s.kind === 'text' || s.kind === 'note') && isInside(cut, end, s.at),
    )
    for (const at of new Set(changes.map((s) => s.at))) {
      const cell = (kind: 'text' | 'note') => {
        const s = changes.find((c) => c.at === at && c.kind === kind)
        return s ? s.value[kind] || '（なし）' : ''
      }
      rows.push(['', formatTimecode(at, project.fps), cell('text'), cell('note')])
    }
  })
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n')
}

export const CSV_MIME = 'text/csv;charset=utf-8'

/** Excel が UTF-8 と判断できるよう BOM を付ける */
export function scriptCsvBlob(project: Project): Blob {
  return new Blob(['﻿' + buildScriptCsv(project)], { type: CSV_MIME })
}

export function exportScriptCsv(project: Project) {
  download(scriptCsvBlob(project), safeFileName(project.title) + '.csv')
}

export function toFps(value: unknown): Fps {
  const n = Number(value)
  return (FPS_OPTIONS as readonly number[]).includes(n) ? (n as Fps) : DEFAULT_FPS
}

export function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(value)
}

export function toColor(value: unknown, fallback: string): string {
  return isColor(value) ? value : fallback
}

function readRefs(list: unknown[]): RefImage[] {
  return list
    .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
    .map((r) => ({
      src: typeof r.src === 'string' ? r.src : '',
      caption: typeof r.caption === 'string' ? r.caption : '',
    }))
    .filter((r) => r.src !== '')
    .slice(0, MAX_REFS)
}

function readSwitches(list: unknown): Switch[] | undefined {
  if (!Array.isArray(list) || list.length === 0) return undefined
  const switches = list.flatMap((raw): Switch[] => {
    const s = (raw ?? {}) as Record<string, unknown>
    const kind = SWITCH_KINDS.find((k) => k === s.kind)
    const at = Number(s.at)
    if (!kind || !Number.isFinite(at)) return []
    const v = (s.value ?? {}) as Record<string, unknown>
    const value = {
      text: typeof v.text === 'string' ? v.text : '',
      note: typeof v.note === 'string' ? v.note : '',
      bgColor: toColor(v.bgColor, DEFAULT_BG_COLOR),
      bgImage: typeof v.bgImage === 'string' && v.bgImage ? v.bgImage : undefined,
      textColor: toColor(v.textColor, DEFAULT_TEXT_COLOR),
      refs: Array.isArray(v.refs) ? readRefs(v.refs) : [],
    }
    // 共有の行と対応しているので、保存されていた id は変えない
    const id = typeof s.id === 'string' && /^[^~]+$/.test(s.id) ? s.id : newId()
    return [{ id, at: Math.max(0, at), kind, value: pickContent(value, kind) }]
  })
  return sortSwitches(switches)
}

/**
 * 素の JSON を検証して Project にする。壊れていれば例外。
 * 古いバージョン（v1: 画像1枚 / v2: images[]）はここで今の形に移す。
 */
export function normalizeProject(data: unknown): Project {
  if (typeof data !== 'object' || data === null) throw new Error('プロジェクトファイルの形式が違います')

  const o = data as Record<string, unknown>
  const version = Number(o.version)
  if (version !== PROJECT_VERSION && !LEGACY_VERSIONS.includes(version)) {
    throw new Error(`対応していないバージョンです（version: ${String(o.version)}）`)
  }
  if (!Array.isArray(o.cuts)) throw new Error('cuts がありません')

  const cuts: Cut[] = o.cuts.map((raw, i) => {
    if (typeof raw !== 'object' || raw === null) throw new Error(`${i + 1} 番目のカットが壊れています`)
    const c = raw as Record<string, unknown>
    const start = Number(c.start)
    if (!Number.isFinite(start)) throw new Error(`${i + 1} 番目のカットの start が数値ではありません`)

    let refs: RefImage[] = []
    if (Array.isArray(c.refs)) {
      refs = readRefs(c.refs)
    } else if (Array.isArray(c.images)) {
      // v2: images: string[]
      refs = c.images.filter((v): v is string => typeof v === 'string').map((src) => ({ src, caption: '' }))
    } else if (typeof c.image === 'string') {
      // v1: image: string
      refs = [{ src: c.image, caption: '' }]
    }

    return {
      id: typeof c.id === 'string' && c.id ? c.id : `imported-${i}`,
      start: Math.max(0, start),
      text: typeof c.text === 'string' ? c.text : '',
      // v1/v2 の shot は行き場がないので、メモの先頭に残しておく
      note: [typeof c.shot === 'string' && c.shot ? `[${c.shot}]` : '', typeof c.note === 'string' ? c.note : '']
        .filter(Boolean)
        .join(' '),
      bgColor: toColor(c.bgColor, DEFAULT_BG_COLOR),
      bgImage: typeof c.bgImage === 'string' ? c.bgImage : undefined,
      textColor: toColor(c.textColor, DEFAULT_TEXT_COLOR),
      refs: refs.slice(0, MAX_REFS),
      switches: readSwitches(c.switches),
    }
  })

  const audioRaw = o.audio as Record<string, unknown> | null | undefined
  const audio =
    audioRaw && typeof audioRaw.fileName === 'string' && Number.isFinite(Number(audioRaw.duration))
      ? {
          fileName: audioRaw.fileName,
          duration: Number(audioRaw.duration),
          key: typeof audioRaw.key === 'string' ? audioRaw.key : undefined,
        }
      : null

  return {
    version: PROJECT_VERSION,
    title: typeof o.title === 'string' && o.title ? o.title : 'untitled',
    fps: toFps(o.fps),
    audio,
    cuts: cuts.sort((a, b) => a.start - b.start),
  }
}

export function parseProjectFile(text: string): Project {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('JSON として読めませんでした')
  }
  return normalizeProject(data)
}
