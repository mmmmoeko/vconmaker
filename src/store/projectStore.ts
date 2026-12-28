import { create } from 'zustand'
import { emptyProject, newCut, type Cut, type CutContent, type Fps, type Project, type Switch, type SwitchKind } from '../types'
import { newId } from '../lib/id'
import { snapToFrame } from '../lib/time'
import { contentAt, isInside, pickContent, sortSwitches } from '../lib/switches'
import { decodePeaks, type Peaks } from '../lib/waveform'
import { engine } from '../audio/engine'

/** 入力欄にフォーカスを飛ばす依頼。▲を新規に打った直後に使う */
export type FocusRequest = { id: string; field: 'time' | 'text'; nonce: number }

type Toast = { id: number; kind: 'info' | 'warn' | 'error'; message: string }

/** MP4 書き出しの進み具合 */
export type ExportState = { running: boolean; progress: number; label: string } | null

type State = {
  project: Project
  /** 起動処理が済んだか。済むまで履歴に積まない */
  hydrated: boolean

  audioBlob: Blob | null
  audioUrl: string | null
  peaks: Peaks | null
  audioLoading: boolean

  selectedId: string | null
  focusRequest: FocusRequest | null
  /** 波形の拡大率（1 = 全体が画面幅に収まる） */
  zoom: number

  exportState: ExportState
  toasts: Toast[]
}

type Actions = {
  markHydrated: () => void

  setTitle: (title: string) => void
  setFps: (fps: Fps) => void

  loadAudioFile: (file: File) => Promise<void>
  clearAudio: () => void

  addCutAt: (time: number, focus?: 'time' | 'text') => string
  updateCut: (id: string, patch: Partial<Omit<Cut, 'id'>>) => void
  moveCut: (id: string, start: number) => void
  removeCut: (id: string) => void
  duplicateCut: (id: string) => void
  /** カットの途中に切り替えを足す。足せない位置なら null */
  addSwitch: (cutId: string, kind: SwitchKind, at: number) => string | null
  updateSwitch: (cutId: string, id: string, patch: Partial<CutContent>) => void
  moveSwitch: (cutId: string, id: string, at: number) => void
  removeSwitch: (cutId: string, id: string) => void
  /** 1つ前のカットの、最後に出ている内容を写す */
  copyPrevious: (cutId: string) => void
  selectCut: (id: string | null) => void
  requestFocus: (id: string, field: 'time' | 'text') => void
  consumeFocusRequest: () => void

  setZoom: (zoom: number) => void
  zoomBy: (factor: number) => void

  setExportState: (state: ExportState) => void
  toast: (kind: Toast['kind'], message: string) => void
  dismissToast: (id: number) => void
}

export type ProjectStore = State & Actions

function sortCuts(cuts: Cut[]): Cut[] {
  return [...cuts].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
}

let toastSeq = 0
let focusSeq = 0

export const useProjectStore = create<ProjectStore>((set, get) => ({
  project: emptyProject(),
  hydrated: false,
  audioBlob: null,
  audioUrl: null,
  peaks: null,
  audioLoading: false,
  selectedId: null,
  focusRequest: null,
  zoom: 1,
  exportState: null,
  toasts: [],

  markHydrated: () => set({ hydrated: true }),

  setTitle: (title) => set((s) => ({ project: { ...s.project, title } })),

  setFps: (fps) =>
    set((s) => ({
      // fps を変えたら ▲ の位置も新しいフレーム境界に乗せ直す
      project: {
        ...s.project,
        fps,
        cuts: s.project.cuts.map((c) => ({
          ...c,
          start: snapToFrame(c.start, fps),
          switches: c.switches?.map((s) => ({ ...s, at: snapToFrame(s.at, fps) })),
        })),
      },
    })),

  loadAudioFile: async (file) => {
    await applyAudio(set, get, file, file.name, { keepMeta: false })
  },

  clearAudio: () => {
    const { audioUrl } = get()
    audioLoadSeq += 1
    if (audioUrl) URL.revokeObjectURL(audioUrl)
    engine.setSource(null)
    set((s) => ({
      audioBlob: null,
      audioUrl: null,
      peaks: null,
      audioLoading: false,
      project: { ...s.project, audio: null },
    }))
  },

  addCutAt: (time, focus = 'text') => {
    const id = newId()
    const { project } = get()
    const duration = project.audio?.duration ?? 0
    const start = snapToFrame(clamp(time, 0, duration || time), project.fps)
    set((s) => ({
      project: { ...s.project, cuts: sortCuts([...s.project.cuts, newCut(id, start)]) },
      selectedId: id,
      focusRequest: { id, field: focus, nonce: ++focusSeq },
    }))
    return id
  },

  updateCut: (id, patch) =>
    set((s) => {
      const cuts = s.project.cuts.map((c) => (c.id === id ? { ...c, ...patch } : c))
      return { project: { ...s.project, cuts: 'start' in patch ? sortCuts(cuts) : cuts } }
    }),

  moveCut: (id, start) => {
    const { project } = get()
    const duration = project.audio?.duration ?? 0
    const next = snapToFrame(clamp(start, 0, duration || start), project.fps)
    set((s) => ({
      project: {
        ...s.project,
        cuts: sortCuts(s.project.cuts.map((c) => (c.id === id ? { ...c, start: next } : c))),
      },
    }))
  },

  removeCut: (id) =>
    set((s) => ({
      project: { ...s.project, cuts: s.project.cuts.filter((c) => c.id !== id) },
      selectedId: s.selectedId === id ? null : s.selectedId,
    })),

  duplicateCut: (id) =>
    set((s) => {
      const src = s.project.cuts.find((c) => c.id === id)
      if (!src) return s
      const duration = s.project.audio?.duration ?? 0
      const { fps } = s.project
      const start = snapToFrame(clamp(src.start + 1, 0, duration || src.start + 1), fps)
      const copy: Cut = {
        ...src,
        id: newId(),
        refs: src.refs.map((r) => ({ ...r })),
        start,
        // 複製は別の場所で使うものなので、切り替えも一緒にずらす
        switches: src.switches?.map((w) => ({ ...w, id: newId(), at: snapToFrame(w.at + start - src.start, fps) })),
      }
      return {
        project: { ...s.project, cuts: sortCuts([...s.project.cuts, copy]) },
        selectedId: copy.id,
        focusRequest: { id: copy.id, field: 'text', nonce: ++focusSeq },
      }
    }),

  addSwitch: (cutId, kind, at) => {
    const { cuts, fps, audio } = get().project
    const index = cuts.findIndex((c) => c.id === cutId)
    const cut = cuts[index]
    const time = snapToFrame(at, fps)
    if (!cut || !isInside(cut, cutEnd(cuts, index, audio?.duration ?? 0), time)) return null
    const switches = cut.switches ?? []
    const same = switches.find((s) => s.kind === kind && s.at === time)
    if (same) return same.id
    const now = contentAt(cut, time)
    // 文字と画像は新しく入れる前提で空から。色と、一部だけ差し替えることの多い参考画像は引き継ぐ
    const value = pickContent({ ...now, text: '', note: '', bgImage: undefined }, kind)
    const id = newId()
    get().updateCut(cutId, { switches: sortSwitches([...switches, { id, at: time, kind, value }]) })
    return id
  },

  updateSwitch: (cutId, id, patch) =>
    editSwitches(get, cutId, (list) =>
      list.map((s) => (s.id === id ? { ...s, value: { ...s.value, ...patch } } : s)),
    ),

  moveSwitch: (cutId, id, at) => {
    const { cuts, fps, audio } = get().project
    const index = cuts.findIndex((c) => c.id === cutId)
    if (index < 0) return
    const list = cuts[index].switches ?? []
    const target = list.find((s) => s.id === id)
    if (!target) return
    // 同じ項目の前後の切り替えは追い越さない
    const end = cutEnd(cuts, index, audio?.duration ?? 0)
    const others = list.filter((s) => s.kind === target.kind && s.id !== id && isInside(cuts[index], end, s.at))
    const before = Math.max(cuts[index].start, ...others.filter((s) => s.at < target.at).map((s) => s.at))
    const after = Math.min(end, ...others.filter((s) => s.at > target.at).map((s) => s.at))
    const lo = Math.round(before * fps) + 1
    const hi = Math.ceil(after * fps - 1e-6) - 1
    if (hi < lo) return
    const next = clamp(Math.round(at * fps), lo, hi) / fps
    editSwitches(get, cutId, (all) => all.map((s) => (s.id === id ? { ...s, at: next } : s)))
  },

  removeSwitch: (cutId, id) => editSwitches(get, cutId, (list) => list.filter((s) => s.id !== id)),

  copyPrevious: (cutId) => {
    const { cuts } = get().project
    const index = cuts.findIndex((c) => c.id === cutId)
    if (index < 1) return
    const { text, note, bgColor, bgImage, textColor, refs } = contentAt(
      cuts[index - 1],
      // 次のカットの頭ちょうどの切り替えは出ていないので、含めない
      cuts[index].start - 1e-6,
    )
    get().updateCut(cutId, { text, note, bgColor, bgImage, textColor, refs })
  },

  selectCut: (id) => set({ selectedId: id }),

  requestFocus: (id, field) => set({ focusRequest: { id, field, nonce: ++focusSeq } }),
  consumeFocusRequest: () => set({ focusRequest: null }),

  setZoom: (zoom) => set({ zoom: clamp(zoom, 1, 32) }),
  // 連打しても取りこぼさないよう、現在値は毎回ストアから読む
  zoomBy: (factor) => set((s) => ({ zoom: clamp(s.zoom * factor, 1, 32) })),

  setExportState: (exportState) => set({ exportState }),

  toast: (kind, message) => set((s) => ({ toasts: [...s.toasts, { id: ++toastSeq, kind, message }] })),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}))

function editSwitches(get: GetFn, cutId: string, edit: (list: Switch[]) => Switch[]) {
  const cut = get().project.cuts.find((c) => c.id === cutId)
  if (cut) get().updateCut(cutId, { switches: sortSwitches(edit(cut.switches ?? [])) })
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}

type SetFn = (partial: Partial<State> | ((s: ProjectStore) => Partial<State>)) => void
type GetFn = () => ProjectStore

/** デコード中に別の音源や別の作品へ切り替わったら、古いほうの結果を捨てるための番号 */
let audioLoadSeq = 0

/** 音源の差し替え。波形デコード → <audio> への接続 → メタ情報の更新までを一括で行う */
async function applyAudio(
  set: SetFn,
  get: GetFn,
  blob: Blob,
  fileName: string,
  opts: { keepMeta: boolean; key?: string },
) {
  const load = ++audioLoadSeq
  set({ audioLoading: true })

  let peaks: Peaks
  try {
    peaks = await decodePeaks(blob)
  } catch (e) {
    if (load !== audioLoadSeq) return
    set({ audioLoading: false })
    get().toast('error', e instanceof Error ? e.message : '音源のデコードに失敗しました')
    return
  }

  if (load !== audioLoadSeq) return

  const prevUrl = get().audioUrl
  if (prevUrl) URL.revokeObjectURL(prevUrl)
  const url = URL.createObjectURL(blob)
  engine.setSource(url)

  const recorded = get().project.audio
  const duration = peaks.duration

  // 復元時は記録済みの尺と照合し、明らかに別テイクなら知らせる
  if (opts.keepMeta && opts.key === undefined && recorded && Math.abs(recorded.duration - duration) > 0.5) {
    get().toast(
      'warn',
      `記録された尺（${recorded.duration.toFixed(1)}秒）と読み込んだ音源（${duration.toFixed(1)}秒）が違います。別のテイクかもしれません。`,
    )
  }

  set((s) => ({
    audioBlob: blob,
    audioUrl: url,
    peaks,
    audioLoading: false,
    project: {
      ...s.project,
      audio: { fileName, duration, key: opts.key ?? (opts.keepMeta ? recorded?.key : '') },
    },
  }))

  // まっさらな状態で音源を入れたら、0:00 に最初の ▲ を置いて入力欄にフォーカスする
  if (!opts.keepMeta && get().project.cuts.length === 0) {
    get().addCutAt(0, 'text')
  }
}

/** 共有で届いた楽曲に替える。読めなければ false */
export async function applySharedAudio(blob: Blob, fileName: string, key: string): Promise<boolean> {
  await applyAudio(useProjectStore.setState, useProjectStore.getState, blob, fileName, { keepMeta: true, key })
  return useProjectStore.getState().project.audio?.key === key
}

// ── Undo / Redo ──────────────────────────────────────────────
// project の変化を外から観察して「変更前と変更後」の組を積む。
// 各アクションに手を入れずに済み、追加のアクションも自動的に対象になる。
//
// 戻すときは丸ごと差し替えず、自分が変えた項目だけを今の内容に当てる。
// 共有中に丸ごと戻すと、あいだに届いた他の人の編集まで消えてしまうため。

const UNDO_LIMIT = 100
/** この間隔以内の連続変更（タイピング、▲のドラッグ）はひとまとめにする */
const UNDO_GROUP_MS = 500

type Edit = { before: Project; after: Project }

const undoPast: Edit[] = []
const undoFuture: Edit[] = []
let historyPaused = false
let lastEditAt = 0

useProjectStore.subscribe((state, prev) => {
  if (historyPaused) return
  // 起動時の復元は履歴に積まない
  if (!state.hydrated || !prev.hydrated) return
  if (state.project === prev.project) return
  const p = prev.project
  const n = state.project
  // 音源の差し替えだけなら積まない（audioBlob までは戻せないので、巻き戻すと不整合になる）
  if (p.cuts === n.cuts && p.title === n.title && p.fps === n.fps) {
    lastEditAt = 0
    return
  }

  const now = Date.now()
  const last = undoPast[undoPast.length - 1]
  if (last && now - lastEditAt <= UNDO_GROUP_MS) {
    last.after = n
  } else {
    undoPast.push({ before: p, after: n })
    if (undoPast.length > UNDO_LIMIT) undoPast.shift()
  }
  lastEditAt = now
  undoFuture.length = 0
})

/** 履歴に積まずに project を差し替える（取り消し・他の人の編集の取り込み） */
export function setProjectOutsideHistory(project: Project) {
  const s = useProjectStore.getState()
  historyPaused = true
  useProjectStore.setState({
    project,
    selectedId: project.cuts.some((c) => c.id === s.selectedId) ? s.selectedId : null,
  })
  historyPaused = false
  // 他の人の編集をまたいで1つの履歴にまとめない
  lastEditAt = 0
}

export function clearHistory() {
  undoPast.length = 0
  undoFuture.length = 0
  lastEditAt = 0
}

/** 別のプロジェクトに切り替える。履歴と音源も入れ替わる */
export async function openWorkspace(opened: Project, audioBlob: Blob | null) {
  const project = { ...opened, cuts: sortCuts(opened.cuts) }
  const { audioUrl } = useProjectStore.getState()
  audioLoadSeq += 1
  if (audioUrl) URL.revokeObjectURL(audioUrl)
  engine.setSource(null)
  clearHistory()
  historyPaused = true
  useProjectStore.setState({
    project,
    audioBlob: null,
    audioUrl: null,
    peaks: null,
    audioLoading: false,
    selectedId: null,
    focusRequest: null,
    zoom: 1,
  })
  historyPaused = false
  if (audioBlob) {
    await applyAudio(useProjectStore.setState, useProjectStore.getState, audioBlob, project.audio?.fileName ?? 'audio', {
      keepMeta: true,
    })
  }
}

/** current のうち from のままの項目だけを to に変える。変える所がなければ null */
function applyEdit(current: Project, from: Project, to: Project): Project | null {
  let changed = false
  const next = { ...current }

  // 楽曲は本体を戻せないので、取り消しの対象にしない
  for (const key of ['title', 'fps'] as const) {
    if (from[key] !== to[key] && current[key] === from[key]) {
      Object.assign(next, { [key]: to[key] })
      changed = true
    }
  }

  const fromCuts = new Map(from.cuts.map((c) => [c.id, c]))
  const toCuts = new Map(to.cuts.map((c) => [c.id, c]))
  const cuts: Cut[] = []

  for (const cut of current.cuts) {
    const f = fromCuts.get(cut.id)
    const t = toCuts.get(cut.id)
    if (!f || f === t) {
      cuts.push(cut)
      continue
    }
    const keys = Object.keys({ ...f, ...t }) as (keyof Cut)[]
    if (!t) {
      // 追加を取り消す。ただし他の人が書き足していたら残す
      if (keys.every((k) => cut[k] === f[k])) changed = true
      else cuts.push(cut)
      continue
    }
    const patch: Partial<Cut> = {}
    for (const k of keys) {
      if (f[k] !== t[k] && cut[k] === f[k]) Object.assign(patch, { [k]: t[k] })
    }
    if (Object.keys(patch).length) {
      cuts.push({ ...cut, ...patch })
      changed = true
    } else {
      cuts.push(cut)
    }
  }

  // 削除を取り消す
  const present = new Set(current.cuts.map((c) => c.id))
  for (const t of to.cuts) {
    if (!fromCuts.has(t.id) && !present.has(t.id)) {
      cuts.push(t)
      changed = true
    }
  }

  return changed ? { ...next, cuts: sortCuts(cuts) } : null
}

export function undoProject() {
  // 他の人が上書きして戻す所がなくなった履歴は飛ばす
  for (let edit = undoPast.pop(); edit; edit = undoPast.pop()) {
    const project = applyEdit(useProjectStore.getState().project, edit.after, edit.before)
    if (!project) continue
    undoFuture.push(edit)
    setProjectOutsideHistory(project)
    return
  }
}

export function redoProject() {
  for (let edit = undoFuture.pop(); edit; edit = undoFuture.pop()) {
    const project = applyEdit(useProjectStore.getState().project, edit.before, edit.after)
    if (!project) continue
    undoPast.push(edit)
    setProjectOutsideHistory(project)
    return
  }
}

/** カットの終了時刻 ＝ 次のカットの開始（最後は音源の終端） */
export function cutEnd(cuts: Cut[], index: number, duration: number): number {
  const next = cuts[index + 1]
  return next ? next.start : Math.max(duration, cuts[index]?.start ?? 0)
}

/** 時刻 t に対応するカットの index（該当なしは -1） */
export function activeCutIndex(cuts: Cut[], t: number): number {
  let lo = 0
  let hi = cuts.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (cuts[mid].start <= t) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return found
}
