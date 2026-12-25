import { useEffect, useRef, useState } from 'react'
import { engine } from './engine'

/** 再生 / 停止の状態だけを React に持ち込む（頻度が低いので state で問題ない） */
export function useIsPlaying(): boolean {
  const [playing, setPlaying] = useState(() => engine.isPlaying())
  useEffect(() => engine.subscribePlaying(setPlaying), [])
  return playing
}

/**
 * 現在時刻を DOM に直接書き込むための購読。
 * ref に入れた要素を毎フレーム自分で更新するので、React の再レンダリングは起きない。
 */
export function useTimeSubscription(handler: (t: number) => void) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => engine.subscribeTime((t) => ref.current(t)), [])
}

/** カットの切り替わりなど「たまにしか変わらない値」を時刻から導出する */
export function useDerivedFromTime<T>(derive: (t: number) => T, deps: unknown[]): T {
  const deriveRef = useRef(derive)
  deriveRef.current = derive
  const [value, setValue] = useState(() => derive(engine.getTime()))

  useEffect(() => {
    // deps が変わったら即座に取り直す（カットを編集した直後にプレビューへ反映させるため）
    setValue(deriveRef.current(engine.getTime()))
    return engine.subscribeTime((t) => {
      const next = deriveRef.current(t)
      setValue((prev) => (Object.is(prev, next) ? prev : next))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  return value
}
