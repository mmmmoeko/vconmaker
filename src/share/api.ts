import type { Change, RemoteRow, SharedMeta } from './merge'

/** スプレッドシート側（sync/Code.gs）との通信 */
/** 案件1つぶんの接続先。招待コードの中身と同じ */
export type Case = { id: string; name: string; url: string; key: string }
export type Connection = Case & { userName: string }
export type Member = { id: string; name: string; cutId: string | null }
export type Conflict = { id: string; field: string; was: unknown; by: string }
export type SyncResult = { rev: number; rows: RemoteRow[]; conflicts: Conflict[]; members: Member[]; images?: boolean; audio?: boolean }

const TIMEOUT_MS = 40_000

const MESSAGES: Record<string, string> = {
  unauthorized: '代表用の合言葉が違います',
  no_token_set: '代表用の合言葉が未設定か、短すぎます。Code.gs の ADMIN_TOKEN に8文字以上で入れて、デプロイし直してください',
  invalid_invite: '招待コードが使えなくなっています。一覧に戻り、代表の人にもらった新しいコードで参加し直してください',
  case_not_found: '案件のスプレッドシートが見つかりません。削除された可能性があります',
  image_too_large: '画像が大きすぎて共有できません',
  bad_image: 'この形式の画像は共有できません',
  image_not_found: '画像が見つかりません。ドライブから削除された可能性があります',
  project_not_found: '共有の作品が見つかりません。シートが削除された可能性があります',
}

/** この画面を開いているあいだの目印。リロードしても同じ人として扱う */
export const clientId: string = (() => {
  const key = 'vconmaker-client'
  const saved = sessionStorage.getItem(key)
  if (saved) return saved
  const id = crypto.getRandomValues(new Uint32Array(3)).join('-')
  sessionStorage.setItem(key, id)
  return id
})()

/** 合言葉や作品の内容を送る先なので、Google 以外の URL なら送る前に止める */
export function checkUrl(url: string): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return 'ウェブアプリ URL を入れてください'
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
  if (!local && (u.protocol !== 'https:' || u.hostname !== 'script.google.com')) {
    return 'https://script.google.com/ で始まる URL を入れてください'
  }
  return u.pathname.endsWith('/exec') ? null : '末尾が /exec の URL を入れてください（/dev は使えません）'
}

async function call<T>(url: string, body: Record<string, unknown>): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      // text/plain にすると事前確認の通信が起きない。Apps Script はそれに応答できない
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...body, clientId }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    throw new Error('共有先につながりません。ネットワークを確認してください')
  }
  let data: T & { error?: string }
  try {
    data = (await res.json()) as T & { error?: string }
  } catch {
    throw new Error('共有先の返事を読めません。デプロイの「アクセスできるユーザー」が「全員」か確認してください')
  }
  if (data.error) throw new Error(MESSAGES[data.error] ?? data.error)
  return data
}

function callCase<T>(conn: Connection, body: Record<string, unknown>): Promise<T> {
  return call<T>(conn.url, { ...body, caseId: conn.id, key: conn.key, name: conn.userName })
}

// ── 代表だけが使うもの ─────────────────────────────────────

export type Admin = { url: string; adminToken: string }

export async function listCases({ url, adminToken }: Admin): Promise<Case[]> {
  const { cases } = await call<{ cases: Omit<Case, 'url'>[] }>(url, { action: 'adminList', adminToken })
  return cases.map((c) => ({ ...c, url }))
}

export async function createCase({ url, adminToken }: Admin, caseName: string): Promise<Case> {
  return { ...(await call<Omit<Case, 'url'>>(url, { action: 'adminCreate', adminToken, caseName })), url }
}

export async function resetCaseKey({ url, adminToken }: Admin, caseId: string): Promise<Case> {
  return { ...(await call<Omit<Case, 'url'>>(url, { action: 'adminResetKey', adminToken, caseId })), url }
}

// ── 作品 ───────────────────────────────────────────────

export async function listProjects(conn: Connection): Promise<{ id: string; title: string }[]> {
  return (await callCase<{ projects: { id: string; title: string }[] }>(conn, { action: 'list' })).projects
}

export async function createProject(conn: Connection, meta: SharedMeta): Promise<string> {
  return (await callCase<{ id: string }>(conn, { action: 'create', meta })).id
}

export async function putImage(conn: Connection, hash: string, dataUrl: string): Promise<void> {
  const [, mime, data] = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl) ?? []
  await callCase(conn, { action: 'putImage', hash, mime, data })
}

export async function getImage(conn: Connection, hash: string): Promise<string> {
  const { mime, data } = await callCase<{ mime: string; data: string }>(conn, { action: 'getImage', hash })
  return `data:${mime};base64,${data}`
}

export function syncProject(
  conn: Connection,
  project: string,
  since: number,
  changes: Change[],
  cutId: string | null,
): Promise<SyncResult> {
  return callCase<SyncResult>(conn, { action: 'sync', project, since, changes, cutId })
}
