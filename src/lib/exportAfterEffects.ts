import type { Zippable } from 'fflate'
import { FRAME_HEIGHT, FRAME_WIDTH, type Cut, type Fps, type Project } from '../types'
import { PAGE_BG, frameFont, frameImageSources, frameTextContent, layoutFrame, type FrameItem, type FrameText } from './frame'
import { ensureFontsFor } from './fonts'
import { loadImage } from './imageCache'
import { resolveImage } from './sharedImages'
import { SWITCH_KINDS, contentAt, segments } from './switches'
import { DEFLATE, STORE, parseDataUrl, zipAsync } from './projectPackage'
import { download, safeFileName } from './projectFile'
import scriptBody from './afterEffects.jsx.txt?raw'

/**
 * After Effects 用の書き出し。
 *
 * aep は非公開の形式でブラウザからは作れないので、
 * After Effects 自身に組み立てさせるスクリプトを素材と一緒に渡す。
 * 実行すると、カットごとのコンポと楽曲が並んだ aep が同じフォルダに保存される。
 *
 *   {PROJECT名}_AE.zip
 *   └ {PROJECT名}_AE/
 *     ├ AfterEffectsで実行.jsx
 *     ├ images/  audio/
 */
const SCRIPT_NAME = 'AfterEffectsで実行.jsx'

/** After Effects で探すフォント（PostScript 名）。先頭から順に、入っているものを使う */
const FONTS = {
  800: ['LINESeedJP-ExtraBold', 'LINESeedJP_OTF-ExtraBold', 'LINESeedJP_TTF-ExtraBold', 'LINESeedJPOTF-ExtraBold', 'LINESeedJPTTF-ExtraBold', 'LINESeedJPStd-ExtraBold', 'HiraginoSans-W8', 'HiraginoSans-W7', 'HiraginoSans-W6', 'NotoSansJP-Black', 'NotoSansJP-Bold', 'YuGothic-Bold', 'Meiryo-Bold'],
  700: ['LINESeedJP-Bold', 'LINESeedJP_OTF-Bold', 'LINESeedJP_TTF-Bold', 'LINESeedJPOTF-Bold', 'LINESeedJPTTF-Bold', 'LINESeedJPStd-Bold', 'HiraginoSans-W7', 'HiraginoSans-W6', 'NotoSansJP-Bold', 'YuGothic-Bold', 'Meiryo-Bold'],
  mono: ['SFMono-Bold', 'Menlo-Bold', 'Consolas-Bold', 'CourierNewPS-BoldMT'],
}

type Rgb = [number, number, number]

function toRgb(color: string): Rgb {
  const hex = color.slice(1)
  const full = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex
  return [0, 2, 4].map((i) => (parseInt(full.slice(i, i + 2), 16) || 0) / 255) as Rgb
}

/** After Effects は文字をベースラインで置くので、1行目のベースラインの高さに直す */
function baselineY(ctx: CanvasRenderingContext2D, item: FrameText): number {
  const ascent = (baseline: CanvasTextBaseline) => {
    ctx.textBaseline = baseline
    return ctx.measureText('あ').fontBoundingBoxAscent
  }
  ctx.font = frameFont(item)
  return item.y + ascent('alphabetic') - ascent(item.baseline)
}

/** After Effects が確実に読める JPEG / PNG にそろえる */
async function imageFile(src: string): Promise<{ bytes: Uint8Array; ext: string } | null> {
  const dataUrl = resolveImage(src)
  if (!dataUrl) return null
  if (/^data:image\/(jpeg|png)[;,]/.test(dataUrl)) return parseDataUrl(dataUrl)

  const img = await loadImage(src).catch(() => null)
  if (!img) return null
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  canvas.getContext('2d')?.drawImage(img, 0, 0)
  return parseDataUrl(canvas.toDataURL('image/png'))
}

/** 文字コードの解釈に左右されないよう、日本語は \uXXXX にしておく */
function toAscii(source: string): string {
  return source.replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
}

type TimedItem = FrameItem & { from?: number; to?: number }

/** 部品ごとに、カットの中で出ている区間（フレーム）を付ける。切り替えない部品には付けない */
function timedItems(
  ctx: CanvasRenderingContext2D,
  cut: Cut,
  number: number,
  fps: Fps,
  duration: number,
  next: number | undefined,
): TimedItem[] {
  const end = next ?? duration
  const frame = (t: number) => Math.round((t - cut.start) * fps)
  // 重なり順を保つため、項目の並びは layoutFrame と同じにする
  return layoutFrame(ctx, { cut, number, fps })
    .filter((item) => item.part === 'fixed')
    .concat(
      (['bg', 'text', 'note', 'refs'] as const satisfies typeof SWITCH_KINDS).flatMap((kind) => {
        const list = segments(cut, end, kind)
        return list.flatMap((seg, i): TimedItem[] =>
          layoutFrame(ctx, { cut: contentAt(cut, seg.from), number, fps })
            .filter((item) => item.part === kind)
            .map((item) =>
              list.length === 1
                ? item
                : { ...item, name: `${item.name}（${i + 1}）`, from: frame(seg.from), to: frame(seg.to) },
            ),
        )
      }),
    )
}

export async function buildAfterEffectsFiles(project: Project, audioBlob: Blob | null): Promise<Zippable> {
  if (project.cuts.length === 0) throw new Error('カットがありません')

  await ensureFontsFor(project.cuts.map(frameTextContent).join(''))
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) throw new Error('canvas を用意できませんでした')

  const { fps } = project
  const files: Zippable = {}

  // 同じ画像を何度も入れないよう、画像ごとに1ファイルにする
  const images = new Map<string, string>()
  for (const src of new Set(project.cuts.flatMap(frameImageSources))) {
    const image = await imageFile(src)
    if (!image) continue
    const path = `images/image${String(images.size + 1).padStart(3, '0')}.${image.ext}`
    files[path] = [image.bytes, STORE]
    images.set(src, path)
  }

  let audio: { file: string; label: string } | null = null
  if (audioBlob) {
    const label = project.audio?.fileName ?? 'music.mp3'
    const ext = /\.([a-z0-9]+)$/i.exec(label)?.[1].toLowerCase() ?? 'mp3'
    audio = { file: `audio/music.${ext}`, label }
    files[audio.file] = [new Uint8Array(await audioBlob.arrayBuffer()), STORE]
  }

  // 長さはすべてフレーム数で決め、After Effects 側で端数が出ないようにする
  const starts = project.cuts.map((c) => Math.round(c.start * fps))
  const frames = Math.max(Math.ceil((project.audio?.duration ?? 0) * fps - 1e-6), starts[starts.length - 1] + fps)

  const cuts = project.cuts.map((cut, index) => {
    const number = String(index + 1).padStart(2, '0')
    const length = (starts[index + 1] ?? frames) - starts[index]
    const heading = cut.text.replace(/\s+/g, ' ').trim().slice(0, 16)
    return {
      name: `C${number}${heading ? ` ${heading}` : ''}`,
      start: starts[index],
      frames: Math.max(1, length),
      hidden: length < 1,
      items: timedItems(ctx, cut, index + 1, fps, frames / fps, project.cuts[index + 1]?.start).flatMap((item): object[] => {
        if (item.type === 'rect') return [{ ...item, color: toRgb(item.color) }]
        if (item.type === 'image') {
          const file = images.get(item.src)
          if (!file) return []
          const { src: _, ...rest } = item
          return [{ ...rest, file, label: file.slice('images/'.length) }]
        }
        const { weight, mono, baseline: _, ...rest } = item
        return [{ ...rest, y: baselineY(ctx, item), color: toRgb(item.color), font: mono ? 'mono' : String(weight) }]
      }),
    }
  })

  const data = {
    name: project.title,
    fileName: safeFileName(project.title),
    width: FRAME_WIDTH,
    height: FRAME_HEIGHT,
    fps,
    frames,
    background: toRgb(PAGE_BG),
    fonts: FONTS,
    files: Object.keys(files),
    audio,
    cuts,
  }

  const code = scriptBody.replace(/^\/\*\*[\s\S]*?\*\/\s*/, '').replace(/^\s*\/\/.*\n/gm, '')
  const script = toAscii(`${code}\nbuildInAfterEffects(${JSON.stringify(data)});\n`)
  files[SCRIPT_NAME] = [new TextEncoder().encode(script), DEFLATE]
  return files
}

export async function exportAfterEffects(project: Project, audioBlob: Blob | null): Promise<void> {
  const folder = `${safeFileName(project.title)}_AE`
  const files = await buildAfterEffectsFiles(project, audioBlob)
  const zipped = await zipAsync(Object.fromEntries(Object.entries(files).map(([path, f]) => [`${folder}/${path}`, f])))
  download(new Blob([zipped.slice().buffer], { type: 'application/zip' }), `${folder}.zip`)
}
