import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny'
import { FRAME_HEIGHT, FRAME_WIDTH, type Project } from '../types'
import { drawFrame, frameImageSources, frameTextContent } from './frame'
import { preloadImages } from './imageCache'
import { ensureFontsFor } from './fonts'
import { contentAt } from './switches'
import { activeCutIndex } from '../store/projectStore'
import { download, safeFileName } from './projectFile'

/**
 * Vコンを MP4 にする。
 *
 * Vコンはカットごとに静止画なので、曲を実時間で再生しながら録画する必要はない。
 * カットの切り替わりでだけ絵を描き直し、あとは同じ絵を尺のぶんだけ並べる。
 * その結果、3分の曲でも数十秒で書き出せる。
 */

/** 1枚のフレームが受け持つ最長の時間。長すぎると再生側でシークが効きにくくなる */
const MAX_FRAME_SECONDS = 1

export type ExportProgress = (progress: number, label: string) => void

export async function exportMp4(
  project: Project,
  audioBlob: Blob,
  onProgress: ExportProgress,
  /** 省略時は従来どおりダウンロード。保存ダイアログで選んだ先に書くときに渡す */
  deliver?: (blob: Blob) => Promise<void>,
): Promise<void> {
  if (project.cuts.length === 0) throw new Error('カットがありません')

  const supportsVideo = await canEncodeVideo('avc', { width: FRAME_WIDTH, height: FRAME_HEIGHT })
  if (!supportsVideo) {
    throw new Error('このブラウザは H.264 の書き出しに対応していません（Chrome / Edge / Safari 17+ でお試しください）')
  }
  const supportsAudio = await canEncodeAudio('aac')

  onProgress(0.02, 'フォントと画像を読み込んでいます…')
  // フォントのサブセットが揃う前に描くと、書き出しだけ別のフォントになってしまう
  await ensureFontsFor(project.cuts.map(frameTextContent).join(''))
  await preloadImages(project.cuts.flatMap(frameImageSources))

  onProgress(0.06, '音声をデコードしています…')
  let audioBuffer: AudioBuffer | null = null
  try {
    const ctx = new OfflineAudioContext(1, 1, 44100)
    audioBuffer = await ctx.decodeAudioData(await audioBlob.arrayBuffer())
  } catch {
    audioBuffer = null
  }

  const duration = Math.max(
    audioBuffer?.duration ?? 0,
    project.audio?.duration ?? 0,
    project.cuts[project.cuts.length - 1].start + 1,
  )

  const canvas = document.createElement('canvas')
  canvas.width = FRAME_WIDTH
  canvas.height = FRAME_HEIGHT
  const ctx2d = canvas.getContext('2d', { alpha: false })
  if (!ctx2d) throw new Error('canvas を用意できませんでした')

  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() })
  const videoSource = new CanvasSource(canvas, {
    codec: 'avc',
    quality: QUALITY_HIGH,
    keyFrameInterval: 2,
  })
  output.addVideoTrack(videoSource, { frameRate: project.fps })

  const audioSource =
    audioBuffer && supportsAudio
      ? new AudioBufferSource({ codec: 'aac', quality: QUALITY_HIGH })
      : null
  if (audioSource) output.addAudioTrack(audioSource)

  await output.start()

  try {
    // カットとその中の切り替えで区切り、長い区間はさらに刻む
    const changes = project.cuts.flatMap((c) => [c.start, ...(c.switches ?? []).map((s) => s.at)])
    const boundaries = [0, ...changes.filter((s) => s > 0 && s < duration), duration]
    const unique = [...new Set(boundaries)].sort((a, b) => a - b)

    for (let i = 0; i < unique.length - 1; i++) {
      const segStart = unique[i]
      const segEnd = unique[i + 1]
      const index = activeCutIndex(project.cuts, segStart)

      drawFrame(ctx2d, {
        cut: index >= 0 ? contentAt(project.cuts[index], segStart) : null,
        number: index + 1,
        fps: project.fps,
      })

      for (let t = segStart; t < segEnd - 1e-6; t += MAX_FRAME_SECONDS) {
        const d = Math.min(MAX_FRAME_SECONDS, segEnd - t)
        await videoSource.add(t, d)
      }
      onProgress(0.1 + 0.7 * (segEnd / duration), '映像を書き出しています…')
    }

    videoSource.close()

    if (audioSource && audioBuffer) {
      onProgress(0.82, '音声を書き出しています…')
      await audioSource.add(audioBuffer)
      audioSource.close()
    }

    onProgress(0.95, 'ファイルをまとめています…')
    await output.finalize()

    const buffer = (output.target as BufferTarget).buffer
    if (!buffer) throw new Error('書き出しに失敗しました')

    const blob = new Blob([buffer], { type: 'video/mp4' })
    if (deliver) {
      onProgress(0.98, '保存しています…')
      await deliver(blob)
    } else {
      download(blob, safeFileName(project.title) + '.mp4')
    }
    onProgress(1, '完了')
  } catch (e) {
    await output.cancel().catch(() => {})
    throw e
  }
}
