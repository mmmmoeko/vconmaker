import { create } from 'zustand'
import type { Project } from '../types'
import { allContents } from './switches'

/**
 * 共有で受け取った画像。
 * カットには本体でなく「vcon-image:目印」を入れておき、描くときにここから本体を探す。
 * 本体は後から届くので、それまでは undefined になる。
 */
const PREFIX = 'vcon-image:'

/** 目印 → data URL */
export const useSharedImages = create<Record<string, string>>(() => ({}))

export const isHash = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)
export const toSharedSrc = (hash: string): string => PREFIX + hash

/** 共有の画像なら目印を、手元で貼った画像なら null を返す */
export const sharedHash = (src: string): string | null => (src.startsWith(PREFIX) ? src.slice(PREFIX.length) : null)

export function resolveImage(src: string): string | undefined {
  const hash = sharedHash(src)
  return hash === null ? src : useSharedImages.getState()[hash]
}

export function useResolvedImage(src: string): string | undefined {
  const hash = sharedHash(src)
  const received = useSharedImages((s) => (hash === null ? undefined : s[hash]))
  return hash === null ? src : received
}

/** 目印は中身から決める。同じ画像なら誰が貼っても同じになる */
export async function hashImage(dataUrl: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(dataUrl))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
}

export function imageSources(project: Project): string[] {
  const all = project.cuts
    .flatMap(allContents)
    .flatMap((c) => [...(c.bgImage ? [c.bgImage] : []), ...(c.refs ?? []).map((r) => r.src)])
  return [...new Set(all)]
}

export function countMissingImages(project: Project): number {
  return imageSources(project).filter((src) => !resolveImage(src)).length
}
