/** reference 画像。Vコンの下段に最大4枚並ぶ */
export type RefImage = {
  /** data URL */
  src: string
  /** 画像の説明。空なら書き出し時に何も描かない */
  caption: string
}

export const MAX_REFS = 4

/** カット1つ ＝ 波形上の ▲マーカー1本 */
export type Cut = {
  id: string
  /** 開始時刻（秒）。終わりは「次のカットの start」で決まる（最後は音源の終端） */
  start: number
  /** メイン文字。白枠の中に大きく出る */
  text: string
  /** メモ文字。メイン枠の右に流し込む */
  note: string
  /** メイン枠の背景色 */
  bgColor: string
  /** メイン枠の背景画像（data URL）。背景色の上に載る */
  bgImage?: string
  /** メイン文字の色 */
  textColor: string
  /** reference 画像（最大 MAX_REFS 枚） */
  refs: RefImage[]
}

export const DEFAULT_BG_COLOR = '#ffffff'
export const DEFAULT_TEXT_COLOR = '#000000'

export function newCut(id: string, start: number): Cut {
  return {
    id,
    start,
    text: '',
    note: '',
    bgColor: DEFAULT_BG_COLOR,
    textColor: DEFAULT_TEXT_COLOR,
    refs: [],
  }
}

/** タイムコードを扱うので整数 fps だけにする（ドロップフレームは考えない） */
export const FPS_OPTIONS = [24, 25, 30, 60] as const
export type Fps = (typeof FPS_OPTIONS)[number]
export const DEFAULT_FPS: Fps = 24

export type AudioMeta = {
  fileName: string
  duration: number
}

export const PROJECT_VERSION = 3 as const
/** 読み込みだけ対応する古いバージョン */
export const LEGACY_VERSIONS = [1, 2]

export type Project = {
  version: typeof PROJECT_VERSION
  /** PROJECT 名。書き出すファイル名にも使う */
  title: string
  fps: Fps
  /** 音源ファイルそのものは .vcon.json には含めない（サイズが現実的でないため） */
  audio: AudioMeta | null
  /** 常に start の昇順を維持する */
  cuts: Cut[]
}

export function emptyProject(): Project {
  return {
    version: PROJECT_VERSION,
    title: 'untitled',
    fps: DEFAULT_FPS,
    audio: null,
    cuts: [],
  }
}

/** 書き出す映像の基準サイズ。プレビューもこの座標系で描いて縮小表示する */
export const FRAME_WIDTH = 1920
export const FRAME_HEIGHT = 1080
