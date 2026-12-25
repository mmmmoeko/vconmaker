import type { Case } from './api'

/**
 * 招待コード。案件の接続先と鍵を1つの文字列にまとめたもの。
 * 暗号ではないので、知っている人は誰でもその案件を編集できる。
 */
const HEAD = 'vcon-'

export function encodeInvite({ id, name, url, key }: Case): string {
  const bytes = new TextEncoder().encode(JSON.stringify([id, key, url, name]))
  return HEAD + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** 読めなければ null。チャットで折り返されて混ざった改行や空白は無視する */
export function decodeInvite(text: string): Case | null {
  const code = text.replace(/\s/g, '')
  if (!code.startsWith(HEAD)) return null
  try {
    const binary = atob(code.slice(HEAD.length).replace(/-/g, '+').replace(/_/g, '/'))
    const json = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
    const values = JSON.parse(json) as unknown
    if (!Array.isArray(values) || values.length !== 4 || !values.every((v) => typeof v === 'string' && v)) return null
    const [id, key, url, name] = values as string[]
    return { id, name, url, key }
  } catch {
    return null
  }
}
