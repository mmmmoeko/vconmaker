import { unzip, zip, type Unzipped, type Zippable } from 'fflate'
import type { Cut, CutContent, Project } from '../types'
import { resolveImage } from './sharedImages'
import { mapImages } from './switches'
import { download, normalizeProject, safeFileName, scriptCsvBlob } from './projectFile'

/**
 * 人に渡す前提の書き出し。
 *
 * ブラウザからフォルダは作れないので、その等価物として zip にまとめる。
 * json だけ渡すと「音源も別で送ってね」という手間が毎回発生するし、
 * 画像を data URL で抱えた json は開くのも重い。
 *
 *   {PROJECT名}.vcon.zip
 *   ├ project.json      画像は data URL ではなく zip 内のパス参照
 *   ├ audio/曲名.mp3
 *   ├ images/cut01-bg.jpg, cut01-ref1.jpg …
 *   └ 台本.csv
 */
export const PACKAGE_EXT = '.vcon.zip'

const PROJECT_ENTRY = 'project.json'
const IMAGE_DIR = 'images'
const AUDIO_DIR = 'audio'

// すでに圧縮済みのものを deflate にかけても時間の無駄なので、無圧縮で格納する
export const STORE = { level: 0 } as const
export const DEFLATE = { level: 6 } as const

type DataUrlParts = { bytes: Uint8Array; ext: string }

export function parseDataUrl(dataUrl: string): DataUrlParts | null {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl)
  if (!match) return null
  const [, mime, isBase64, payload] = match

  let bytes: Uint8Array
  if (isBase64) {
    const binary = atob(payload)
    bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(payload))
  }

  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg'
  return { bytes, ext }
}

function bytesToDataUrl(bytes: Uint8Array, fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase()
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg'
  let binary = ''
  // 引数の数に上限があるので、まとめて渡さず小分けにする
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return `data:${mime};base64,${btoa(binary)}`
}

export function zipAsync(files: Zippable): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(files, {}, (err, data) => (err ? reject(err) : resolve(data)))
  })
}

function unzipAsync(data: Uint8Array): Promise<Unzipped> {
  return new Promise((resolve, reject) => {
    unzip(data, (err, files) => (err ? reject(err) : resolve(files)))
  })
}

export async function exportProjectPackage(
  project: Project,
  audioBlob: Blob | null,
): Promise<void> {
  const files: Zippable = {}

  // 画像を切り出して、json 側はパス参照に置き換える
  const cuts: Cut[] = project.cuts.map((cut, cutIndex) => {
    const no = String(cutIndex + 1).padStart(2, '0')

    const extract = (source: string, name: string): string | undefined => {
      const dataUrl = resolveImage(source)
      if (!dataUrl) return undefined
      const parsed = parseDataUrl(dataUrl)
      // data URL でないものはそのまま通す（すでにパス参照の場合など）
      if (!parsed) return dataUrl
      const path = `${IMAGE_DIR}/cut${no}-${name}.${parsed.ext}`
      files[path] = [parsed.bytes, STORE]
      return path
    }

    return {
      ...cut,
      ...mapImages(cut, extract),
      switches: cut.switches?.map((s, i) => ({
        ...s,
        value: mapImages(s.value, (src, name) => extract(src, `sw${i + 1}-${name}`)),
      })),
    }
  })

  if (audioBlob && project.audio) {
    const audioPath = `${AUDIO_DIR}/${project.audio.fileName}`
    files[audioPath] = [new Uint8Array(await audioBlob.arrayBuffer()), STORE]
  }

  const payload: Project = { ...project, cuts }
  files[PROJECT_ENTRY] = [new TextEncoder().encode(JSON.stringify(payload, null, 2)), DEFLATE]
  files['台本.csv'] = [new Uint8Array(await scriptCsvBlob(project).arrayBuffer()), DEFLATE]

  const zipped = await zipAsync(files)
  download(
    new Blob([zipped.slice().buffer], { type: 'application/zip' }),
    safeFileName(project.title) + PACKAGE_EXT,
  )
}

export type ImportedPackage = { project: Project; audio: Blob | null }

export async function readProjectPackage(file: File): Promise<ImportedPackage> {
  const entries = await unzipAsync(new Uint8Array(await file.arrayBuffer()))

  const projectBytes = entries[PROJECT_ENTRY]
  if (!projectBytes) throw new Error('zip の中に project.json が見つかりません')

  const raw = JSON.parse(new TextDecoder().decode(projectBytes)) as unknown

  // zip 内のパス参照を data URL に戻してから、いつもの検証にかける
  const resolve = (value: unknown): string | undefined => {
    if (typeof value !== 'string' || value === '') return undefined
    if (value.startsWith('data:')) return value
    const bytes = entries[value]
    return bytes ? bytesToDataUrl(bytes, value) : undefined
  }

  if (typeof raw === 'object' && raw !== null && Array.isArray((raw as { cuts?: unknown }).cuts)) {
    for (const cut of (raw as { cuts: Cut[] }).cuts) {
      const contents: Partial<CutContent>[] = [cut]
      if (Array.isArray(cut.switches)) contents.push(...cut.switches.map((s) => s?.value ?? {}))
      for (const c of contents) {
        if (c.refs && !Array.isArray(c.refs)) delete c.refs
        Object.assign(c, mapImages(c, resolve))
      }
    }
  }

  const project = normalizeProject(raw)

  // 音源は最初に見つかった audio/ 配下のファイル
  let audio: Blob | null = null
  const audioPath = Object.keys(entries).find((p) => p.startsWith(`${AUDIO_DIR}/`) && entries[p].length > 0)
  if (audioPath) {
    // Uint8Array のバッファをそのまま渡すと余計な領域まで含むことがあるので slice する
    const bytes = entries[audioPath]
    audio = new Blob([bytes.slice().buffer], { type: 'application/octet-stream' })
    if (project.audio) project.audio = { ...project.audio, fileName: audioPath.slice(AUDIO_DIR.length + 1) }
  }

  return { project, audio }
}
