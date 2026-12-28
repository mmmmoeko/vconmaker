/** reference 画像。Vコンの下段に最大4枚並ぶ */
export type RefImage = {
  /** data URL */
  src: string
  /** 画像の説明。空なら書き出し時に何も描かない */
  caption: string
}

export const MAX_REFS = 4

/** Vコン1枚の絵の中身 */
export type CutContent = {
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

/** 別々に切り替えられる単位 */
export type SwitchKind = 'text' | 'bg' | 'refs' | 'note'

/** カットの途中で、1つの項目だけを切り替える */
export type Switch = {
  id: string
  /** 曲の時刻（秒）。カットの頭からの秒数ではない */
  at: number
  kind: SwitchKind
  /** kind に対応する項目だけが入る */
  value: Partial<CutContent>
}

/** カット1つ ＝ 波形上の ▲マーカー1本。中身は、カットの頭から出る内容 */
export type Cut = CutContent & {
  id: string
  /** 開始時刻（秒）。終わりは「次のカットの start」で決まる（最後は音源の終端） */
  start: number
  /** カットの中の切り替え。常に at の昇順。使っていないカットや古い保存には無い */
  switches?: Switch[]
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
  /**
   * 共有の楽曲と同じものかを見分ける目印。
   * 空文字は、手元で読み込んだばかりでまだ共有していない曲。無いのは、楽曲を共有できる前の保存。
   */
  key?: string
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
