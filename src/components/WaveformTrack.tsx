import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { cutEnd, useProjectStore } from '../store/projectStore'
import { engine } from '../audio/engine'
import { useTimeSubscription } from '../audio/hooks'
import { formatTimecode } from '../lib/time'
import WaveformCanvas from './WaveformCanvas'
import { Marker, MARKER_LANE } from './Marker'
import SwitchLanes, { LANES_HEIGHT } from './SwitchLanes'

/** ▲ の右クリックで出すメニュー */
type MarkerMenu = { cutId: string; x: number; y: number }

const WAVE_HEIGHT = 120
/** トラックの左右に空ける余白。冒頭と末尾の ▲ を掴めるようにするため */
const EDGE_PAD = 28

/**
 * 編集の主役。波形の上に ▲マーカーを並べ、ドラッグで位置を詰められるようにする。
 * canvas は「見えている範囲」だけを描き、マーカーと再生ヘッドはその上に DOM で重ねる。
 */
export default function WaveformTrack() {
  const peaks = useProjectStore((s) => s.peaks)
  const cuts = useProjectStore((s) => s.project.cuts)
  const fps = useProjectStore((s) => s.project.fps)
  const duration = useProjectStore((s) => s.project.audio?.duration ?? 0)
  const audioLoading = useProjectStore((s) => s.audioLoading)
  const zoom = useProjectStore((s) => s.zoom)
  const zoomBy = useProjectStore((s) => s.zoomBy)
  const selectedId = useProjectStore((s) => s.selectedId)
  const addCutAt = useProjectStore((s) => s.addCutAt)

  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const playheadRef = useRef<HTMLDivElement>(null)
  const [viewWidth, setViewWidth] = useState(0)
  const [scrollLeft, setScrollLeft] = useState(0)
  const [menu, setMenu] = useState<MarkerMenu | null>(null)

  const totalHeight = MARKER_LANE + WAVE_HEIGHT
  const contentWidth = Math.max(viewWidth, viewWidth * zoom)
  // 波形本体は左右の余白を除いた範囲に収める
  const trackWidth = Math.max(1, contentWidth - EDGE_PAD * 2)
  const pxPerSecond = duration > 0 ? trackWidth / duration : 0

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const update = () => setViewWidth(el.clientWidth)
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // ズームやウィンドウ幅が変わると 1 秒あたりの px が変わる。
  // 次の時刻イベントが来るまで再生ヘッドが古い位置に取り残されるので、ここで置き直す。
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || pxPerSecond <= 0) return
    const x = EDGE_PAD + engine.getTime() * pxPerSecond
    if (playheadRef.current) playheadRef.current.style.transform = `translateX(${x}px)`
    el.scrollLeft = Math.max(0, x - el.clientWidth / 2)
    setScrollLeft(el.scrollLeft)
  }, [pxPerSecond])

  // 再生ヘッド。React の再レンダリングを挟まずに毎フレーム transform だけ書き換える
  useTimeSubscription((t) => {
    const x = EDGE_PAD + t * pxPerSecond
    if (playheadRef.current) playheadRef.current.style.transform = `translateX(${x}px)`
    const el = scrollRef.current
    if (!el || !engine.isPlaying()) return
    const margin = 60
    if (x < el.scrollLeft + margin || x > el.scrollLeft + el.clientWidth - margin) {
      el.scrollLeft = Math.max(0, x - el.clientWidth / 2)
    }
  })

  const timeAtClientX = useCallback(
    (clientX: number): number | null => {
      const content = contentRef.current
      if (!content || duration <= 0) return null
      const rect = content.getBoundingClientRect()
      const p = clientX - rect.left - EDGE_PAD
      return Math.min(duration, Math.max(0, (p / trackWidth) * duration))
    },
    [trackWidth, duration],
  )

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    const t = timeAtClientX(e.clientX)
    if (t !== null) engine.seek(t)
  }

  function handleDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    const t = timeAtClientX(e.clientX)
    if (t !== null) addCutAt(t)
  }

  const hasAudio = duration > 0
  const selectedIndex = hasAudio ? cuts.findIndex((c) => c.id === selectedId) : -1

  // canvas は画面に見えている範囲だけを描く。
  // トラック座標（0..trackWidth）と canvas 内の x を、余白ぶんずらして対応させる。
  const visible = (() => {
    const clamp = (v: number) => Math.min(trackWidth, Math.max(0, v))
    const pFrom = clamp(scrollLeft - EDGE_PAD)
    const pTo = clamp(scrollLeft + viewWidth - EDGE_PAD)
    return {
      fromFrac: pFrom / trackWidth,
      toFrac: pTo / trackWidth,
      xStart: pFrom + EDGE_PAD - scrollLeft,
      xEnd: pTo + EDGE_PAD - scrollLeft,
    }
  })()

  return (
    <section className="border-t border-line bg-surface">
      <header className="flex items-center gap-3 px-3 py-1.5 text-xs text-muted">
        <div className="flex flex-col items-start gap-1">
          <span className="font-bold text-ink">波形</span>
          <button
            type="button"
            onClick={() => addCutAt(engine.getTime())}
            disabled={!hasAudio}
            className="rounded-lg border border-mint-600 px-2.5 py-1 text-xs font-bold whitespace-nowrap text-mint-700 transition hover:bg-mint-50 disabled:cursor-not-allowed disabled:opacity-40"
            title="現在の再生位置に ▲ を打つ（N）"
          >
            ＋ ここにカット <span className="ml-0.5 font-normal text-muted">N</span>
          </button>
        </div>
        <span className="hidden sm:inline">
          クリックでシーク／<b className="text-ink-soft">ダブルクリック</b>でカット追加／▲を
          <b className="text-ink-soft">ドラッグ</b>で移動
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <button type="button" onClick={() => zoomBy(0.5)} disabled={zoom <= 1} className="btn px-2 py-0.5" title="縮小">
            −
          </button>
          <span className="tabular w-10 text-center">{zoom < 1.05 ? '全体' : `${Math.round(zoom)}x`}</span>
          <button type="button" onClick={() => zoomBy(2)} disabled={zoom >= 32} className="btn px-2 py-0.5" title="拡大">
            ＋
          </button>
        </div>
      </header>

      <div
        ref={scrollRef}
        className="thin-scroll overflow-x-auto overflow-y-hidden"
        onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
      >
        <div
          ref={contentRef}
          className="relative select-none"
          style={{ width: contentWidth, paddingTop: MARKER_LANE, cursor: hasAudio ? 'text' : 'default' }}
          onPointerDown={handlePointerDown}
          onDoubleClick={handleDoubleClick}
        >
          <WaveformCanvas
            peaks={peaks}
            viewWidth={viewWidth}
            height={WAVE_HEIGHT}
            duration={duration || 1}
            fromFrac={visible.fromFrac}
            toFrac={visible.toFrac}
            xStart={visible.xStart}
            xEnd={visible.xEnd}
          />

          {selectedIndex >= 0 && (
            <SwitchLanes
              cut={cuts[selectedIndex]}
              end={cutEnd(cuts, selectedIndex, duration)}
              fps={fps}
              pxPerSecond={pxPerSecond}
              originX={EDGE_PAD}
              timeAtClientX={timeAtClientX}
            />
          )}

          <div
            ref={playheadRef}
            className="pointer-events-none absolute top-0 z-30 w-px bg-ink"
            style={{ height: totalHeight + (selectedIndex >= 0 ? LANES_HEIGHT : 0), left: 0, willChange: 'transform' }}
          >
            <div className="absolute -left-[3px] top-0 h-1.5 w-[7px] bg-ink" />
          </div>

          {/*
            マーカーのラベルは横に伸びるので、そのままだと親のスクロール幅を押し広げてしまう。
            overflow: clip で切り取って、拡大していないときは横スクロールが出ないようにする。
          */}
          {hasAudio && (
            <div
              className="pointer-events-none absolute inset-0"
              style={{ overflow: 'clip', overflowClipMargin: '14px' }}
            >
              {cuts.map((cut, i) => {
                const next = cuts[i + 1]
                const gapToNext = next
                  ? (next.start - cut.start) * pxPerSecond
                  : Number.POSITIVE_INFINITY
                return (
                  <Marker
                    key={cut.id}
                    cut={cut}
                    number={i + 1}
                    fps={fps}
                    selected={cut.id === selectedId}
                    pxPerSecond={pxPerSecond}
                    originX={EDGE_PAD}
                    height={totalHeight}
                    gapToNext={gapToNext}
                    onContextMenu={(e) => setMenu({ cutId: cut.id, x: e.clientX, y: e.clientY })}
                  />
                )
              })}
            </div>
          )}

          {!hasAudio && (
            <div
              className="absolute inset-x-0 flex items-center justify-center text-sm text-muted"
              style={{ top: MARKER_LANE, height: WAVE_HEIGHT }}
            >
              {audioLoading ? '音源を解析しています…' : '楽曲を読み込むとここに波形が出ます'}
            </div>
          )}
        </div>
      </div>

      {menu && <MarkerContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </section>
  )
}

function MarkerContextMenu({ menu, onClose }: { menu: MarkerMenu; onClose: () => void }) {
  const store = useProjectStore.getState()
  const cutIndex = store.project.cuts.findIndex((c) => c.id === menu.cutId)
  const cut = store.project.cuts[cutIndex]
  if (!cut) return null

  const fps = store.project.fps
  const tc = formatTimecode(cut.start, fps)
  // 画面下端（波形は常に下にある）なので、メニューはカーソルの上側に開く
  const openUpward = menu.y > window.innerHeight - 180
  const left = Math.min(menu.x, window.innerWidth - 208)

  const item =
    'flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition hover:bg-subtle'

  return (
    <>
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault()
          onClose()
        }}
      />
      <div
        role="menu"
        className="card fade-in fixed z-50 w-52 p-1 shadow-lg"
        style={{ left, top: menu.y, transform: openUpward ? 'translateY(-100%)' : undefined }}
      >
        <div className="tabular px-2.5 pt-1 pb-0.5 text-[10px] text-muted">
          #{cutIndex + 1}　{tc}
        </div>
        <button
          type="button"
          role="menuitem"
          className={item}
          onClick={() => {
            store.duplicateCut(cut.id)
            onClose()
          }}
        >
          複製
        </button>
        <button
          type="button"
          role="menuitem"
          className={item}
          onClick={() => {
            void navigator.clipboard
              .writeText(tc)
              .then(() => store.toast('info', `タイムコード ${tc} をコピーしました`))
              .catch(() => store.toast('error', 'コピーできませんでした'))
            onClose()
          }}
        >
          タイムコードをコピー
        </button>
        <div className="mx-1 my-1 border-t border-line" />
        <button
          type="button"
          role="menuitem"
          className={`${item} text-danger hover:bg-danger/10`}
          onClick={() => {
            store.removeCut(cut.id)
            onClose()
          }}
        >
          このカットを削除
        </button>
      </div>
    </>
  )
}
