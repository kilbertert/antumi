import { randomBytes } from 'node:crypto'
import type { AccountSession } from '../agent-adapter'

// WorkBuddy's browser sign-in and its renewal, done as the app's own client does them (the device-code flow its plugin API offers:
// ask for a state, the user signs in at the page it names, then ask for the token by that state). It goes out as the official
// client: the app's name and version in the headers and on the sign-in page; docs/WORKBUDDY.md says what that risks.
// Written from the app's and Magpie's plugin's code; none of it has been tried against the real service.

export type SignInSite = { endpoint: string; platform: string; app: string; cli: string; appName: string }

// The two sites, as the app's product.json names them. The version is the app's own, which the sign-in page asks for.
export const SIGN_IN_SITES: Record<string, SignInSite> = {
  china: { endpoint: 'https://copilot.tencent.com', platform: 'workbuddy', app: '5.9.3', cli: '2.165.0', appName: 'WorkBuddy' },
  international: { endpoint: 'https://www.workbuddy.ai', platform: 'workbuddy-ai', app: '5.9.3', cli: '2.165.0', appName: 'workbuddy-ai' }
}

// What a sign-in leaves, kept as the account's credential: the tokens, when each ends (ms), and who it is.
export type Session = AccountSession

export class SignInError extends Error {
  constructor(message: string, readonly code: number, readonly status: number) {
    super(message)
  }
  // The service saying the sign-in is gone, rather than being out of reach.
  get refused(): boolean {
    return this.status === 401 || /invalid_grant|invalid_token/i.test(this.message)
  }
}

// The sign-in is gone, not merely out of reach: no refresh token is left (none was given, or it has run out), which is not an error of
// the service but a state of the account.
export class SignInGone extends Error {
  readonly refused = true
}

const SIGN_IN_MS = 5 * 60_000
const POLL_MS = 1000
const EARLY_MS = 60_000
// A sign-in minted to live this long is renewed before it nears its end, and once a day old, as the app renews its own at each
// start: each renewal gives a new refresh token with a new window, so a session in use never runs out.
const AHEAD_MS = 10 * 86_400_000
const LONG_MS = 2 * AHEAD_MS
const AGED_MS = 86_400_000

type Envelope = { code?: unknown; msg?: unknown; message?: unknown; data?: unknown }

async function call(site: SignInSite, method: 'GET' | 'POST', path: string, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(site.endpoint + path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': `WorkBuddy/${site.app}`, ...headers },
    body: method === 'POST' ? '{}' : undefined,
    signal: AbortSignal.timeout(30_000)
  })
  const text = await response.text()
  let envelope: Envelope = {}
  try { envelope = JSON.parse(text) as Envelope } catch { /* not JSON: said by the status below */ }
  const code = Number.parseInt(String(envelope.code ?? 0), 10) || 0
  const said = typeof envelope.msg === 'string' && envelope.msg ? envelope.msg : typeof envelope.message === 'string' ? envelope.message : ''
  if (!response.ok || code !== 0) throw new SignInError(`WorkBuddy：${said || text.slice(0, 120) || response.statusText}（${response.status}${code ? `，错误码 ${code}` : ''}）`, code, response.status)
  return envelope.data
}

// The headers the app's own client puts on its calls.
export function clientHeaders(site: SignInSite, session: { domain: string; enterpriseId: string }): Record<string, string> {
  return {
    'X-Product': 'SaaS',
    'X-IDE-Type': 'WorkBuddy',
    'X-IDE-Name': 'WorkBuddy',
    'X-IDE-Version': site.app,
    'X-Requested-With': 'XMLHttpRequest',
    'X-Domain': session.domain || new URL(site.endpoint).host,
    'User-Agent': `WorkBuddy/${site.app} ${site.appName}/${site.app} CLI/${site.cli}`,
    ...(session.enterpriseId ? { 'X-Enterprise-Id': session.enterpriseId, 'X-Tenant-Id': session.enterpriseId } : {})
  }
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {})
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const positive = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0)

export type SignInStart = { url: string; state: string }

export async function beginSignIn(site: SignInSite): Promise<SignInStart> {
  const data = record(await call(site, 'POST', `/v2/plugin/auth/state?platform=${encodeURIComponent(site.platform)}`, { 'X-No-Authorization': 'true', 'X-No-User-Id': 'true', 'X-No-Enterprise-Id': 'true', 'X-No-Department-Info': 'true' }))
  const state = text(data.state)
  const page = text(data.authUrl)
  if (!state || !page) throw new Error('WorkBuddy 没有给出登录页')
  const url = new URL(page)
  if (url.protocol !== 'https:') throw new Error('WorkBuddy 给出的登录页不是 https，已拒绝')
  // As the app opens it: its own version (the China page hides some sign-in ways below 5.8.0) and a session id.
  url.searchParams.set('version', site.app)
  url.searchParams.set('loginSessionId', randomBytes(16).toString('hex'))
  return { url: url.toString(), state }
}

export type Clock = { sleep(ms: number): Promise<void>; now(): number }
const REAL: Clock = { sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now: Date.now }

// Asks until the service answers with data: the codes that mean "not yet" are waited out, any other is an error.
async function poll(site: SignInSite, path: string, headers: Record<string, string>, notYet: number, until: number, clock: Clock): Promise<Record<string, unknown>> {
  for (;;) {
    if (clock.now() > until) throw new Error('WorkBuddy 登录超时，请重新开始')
    try {
      const data = record(await call(site, 'GET', path, headers))
      if (Object.keys(data).length) return data
    } catch (error) {
      if (!(error instanceof SignInError && (error.code === notYet || error.status === 408 || error.status === 429))) throw error
    }
    await clock.sleep(POLL_MS)
  }
}

// What the service gave (a sign-in's or a renewal's), put over the session: times given as an instant or as seconds from now.
function merge(session: Partial<Session>, got: Record<string, unknown>, now: number): Session {
  const access = text(got.accessToken)
  const out: Session = { access, refresh: session.refresh ?? '', expires: session.expires ?? 0, refreshExpiresAt: session.refreshExpiresAt ?? 0, domain: session.domain ?? '', uid: session.uid ?? '', enterpriseId: session.enterpriseId ?? '', name: session.name ?? null }
  const refresh = text(got.refreshToken)
  if (refresh) out.refresh = refresh
  if (text(got.domain)) out.domain = text(got.domain)
  if (positive(got.expiresAt)) out.expires = positive(got.expiresAt)
  else if (positive(got.expiresIn)) out.expires = now + positive(got.expiresIn) * 1000
  if (positive(got.refreshExpiresAt)) out.refreshExpiresAt = positive(got.refreshExpiresAt)
  else if (positive(got.refreshExpiresIn)) out.refreshExpiresAt = now + positive(got.refreshExpiresIn) * 1000
  else if (refresh) {
    // A new refresh token whose end is not stated ends when its own claims say, else is unknown: never the old one's end.
    const exp = positive(claimsOf(refresh)?.exp)
    out.refreshExpiresAt = exp ? exp * 1000 : 0
  }
  return out
}

export async function completeSignIn(site: SignInSite, state: string, options: Partial<Clock> & { deadline?: number } = {}): Promise<Session> {
  const clock: Clock = { sleep: options.sleep ?? REAL.sleep, now: options.now ?? REAL.now }
  const until = clock.now() + (options.deadline ?? SIGN_IN_MS)
  const query = encodeURIComponent(state)
  const token = await poll(site, `/v2/plugin/auth/token?state=${query}`, {}, 11217, until, clock)
  if (!text(token.accessToken)) throw new Error('WorkBuddy 没有送回令牌')
  const session = merge({}, token, clock.now())
  const who = await poll(site, `/v2/plugin/login/account?state=${query}`, { Authorization: `Bearer ${session.access}`, 'X-Domain': session.domain || new URL(site.endpoint).host, 'X-No-User-Id': 'true', 'X-No-Enterprise-Id': 'true' }, 12151, until, clock)
  return { ...session, uid: text(who.uid), enterpriseId: text(who.enterpriseId).trim(), name: text(who.nickname) || text(who.phoneNumber) || text(who.uid) || null }
}

function claimsOf(token: string): Record<string, unknown> | null {
  const segment = token.split('.')[1]
  if (!segment) return null
  try {
    return record(JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')))
  } catch {
    return null
  }
}

export function refreshable(session: Session, now: number): boolean {
  return Boolean(session.refresh) && !(session.refreshExpiresAt > 0 && now >= session.refreshExpiresAt)
}

// Whether the sign-in has ended for good: its access token has run out and no refresh token is left to renew it with. One whose
// access token names no end is not known to have ended.
export function sessionEnded(session: Session, now: number): boolean {
  return session.expires > 0 && now >= session.expires && !refreshable(session, now)
}

// Whether to spend the refresh token now: the access token is about to end, or it was minted to live long and is near its end
// (10 days) or a day old. Never without a refresh token that still works.
export function renewalDue(session: Session, now: number): boolean {
  if (!refreshable(session, now)) return false
  if (session.expires > 0 && now >= session.expires - EARLY_MS) return true
  const claims = claimsOf(session.access)
  const issued = positive(claims?.iat)
  const ends = positive(claims?.exp)
  const life = issued && ends > issued ? (ends - issued) * 1000 : 0
  if (life < LONG_MS || session.expires <= 0) return false
  return session.expires - now <= AHEAD_MS || now - issued * 1000 >= AGED_MS
}

// Spends the refresh token once and gives the session it made. Whoever calls it must keep the result: the old refresh token is
// spent, and a second renewal with it is refused.
export async function renewSession(site: SignInSite, session: Session, now = Date.now()): Promise<Session> {
  if (!refreshable(session, now)) throw new SignInGone('这个 WorkBuddy 账号的登录已失效，请重新登录')
  const data = record(await call(site, 'POST', '/v2/plugin/auth/token/refresh', { ...clientHeaders(site, session), 'X-Refresh-Token': session.refresh, 'X-Auth-Refresh-Source': 'plugin' }))
  if (!text(data.accessToken)) throw new Error('WorkBuddy 没有给出新的令牌')
  return merge(session, data, now)
}
