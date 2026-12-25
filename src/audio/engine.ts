/**
 * 再生の中枢。<audio> 要素ひとつを唯一の時計として扱う。
 *
 * 現在時刻は 60fps で流れてくるので React の state には載せない。
 * 購読者（再生ヘッド・時刻表示・プレビュー）が自前で DOM を書き換える。
 */
class AudioEngine {
  readonly el: HTMLAudioElement
  private timeListeners = new Set<(t: number) => void>()
  private playingListeners = new Set<(playing: boolean) => void>()
  private rafId: number | null = null

  constructor() {
    this.el = new Audio()
    this.el.preload = 'auto'
    this.el.addEventListener('play', () => {
      this.emitPlaying()
      this.startLoop()
    })
    this.el.addEventListener('pause', () => {
      this.emitPlaying()
      this.stopLoop()
      this.emitTime()
    })
    this.el.addEventListener('ended', () => {
      this.emitPlaying()
      this.stopLoop()
      this.emitTime()
    })
    this.el.addEventListener('seeked', () => this.emitTime())
    this.el.addEventListener('loadedmetadata', () => this.emitTime())
  }

  private startLoop() {
    if (this.rafId !== null) return
    const tick = () => {
      this.emitTime()
      this.rafId = requestAnimationFrame(tick)
    }
    this.rafId = requestAnimationFrame(tick)
  }

  private stopLoop() {
    if (this.rafId === null) return
    cancelAnimationFrame(this.rafId)
    this.rafId = null
  }

  private emitTime() {
    const t = this.el.currentTime
    for (const cb of this.timeListeners) cb(t)
  }

  private emitPlaying() {
    const p = this.isPlaying()
    for (const cb of this.playingListeners) cb(p)
  }

  /** 現在時刻（秒）を購読する。返り値を呼ぶと解除。登録直後に一度呼ばれる */
  subscribeTime(cb: (t: number) => void): () => void {
    this.timeListeners.add(cb)
    cb(this.el.currentTime)
    return () => {
      this.timeListeners.delete(cb)
    }
  }

  /** 再生中かどうかを購読する。登録直後に一度呼ばれる */
  subscribePlaying(cb: (playing: boolean) => void): () => void {
    this.playingListeners.add(cb)
    cb(this.isPlaying())
    return () => {
      this.playingListeners.delete(cb)
    }
  }

  setSource(url: string | null) {
    this.pause()
    if (url) {
      this.el.src = url
      this.el.load()
    } else {
      this.el.removeAttribute('src')
      this.el.load()
    }
    this.emitTime()
  }

  getTime(): number {
    return this.el.currentTime
  }

  getDuration(): number {
    const d = this.el.duration
    return Number.isFinite(d) ? d : 0
  }

  isPlaying(): boolean {
    return !this.el.paused && !this.el.ended
  }

  hasSource(): boolean {
    return Boolean(this.el.getAttribute('src'))
  }

  seek(t: number) {
    if (!this.hasSource()) return
    const max = this.getDuration() || t
    this.el.currentTime = Math.min(Math.max(0, t), max)
    // seeked イベントを待たずに即座に反映させる（ドラッグ中の追従を滑らかにするため）
    this.emitTime()
  }

  play() {
    if (!this.hasSource()) return
    void this.el.play().catch(() => {
      /* ユーザー操作前の自動再生ブロックは無視してよい */
    })
  }

  pause() {
    this.el.pause()
  }

  toggle() {
    if (this.isPlaying()) this.pause()
    else this.play()
  }

  setVolume(v: number) {
    this.el.volume = Math.min(1, Math.max(0, v))
  }
}

export const engine = new AudioEngine()
