import { z } from 'zod'
import type { UsageWindow } from '@antumi/protocol'
import { fetchUsageJson, UsageFetchError, type UsageReading } from '../../usage-source'
import type { CreditsAuth } from '../agent-adapter'

// WorkBuddy's balance and check-in are on its billing service, the same calls its desktop app makes with the user's sign-in
// (billing/meter). Antumi makes them with a token the user gives it for an account (never one read out of the app's own
// store, which that app keeps encrypted), and says what it read, or why it could not, rather than a number it guessed.

// The billing service of each site, where the app's own client asks (the China one is its API host, copilot.tencent.com).
const ORIGINS: Record<string, string> = { china: 'https://copilot.tencent.com', international: 'https://www.workbuddy.ai' }

// The service an edition's account lives on; null for an edition that has none.
export function workbuddyOrigin(edition: string | null | undefined): string | null {
  return ORIGINS[edition ?? ''] ?? null
}

// `client`: the headers of the app's own client, sent with a browser sign-in's calls (workbuddy-signin.ts); none with a token the user gave.
export type { CreditsAuth }

const headers = (auth: CreditsAuth): Record<string, string> => ({
  ...auth.client, Authorization: `Bearer ${auth.token}`, 'X-User-Id': encodeURIComponent(auth.userId), 'Content-Type': 'application/json', Accept: 'application/json'
})

const Envelope = z.looseObject({ code: z.number().optional(), msg: z.string().optional(), data: z.unknown().optional() })

// A capacity as the service sends it: a string ("438.88") or now and then a number; empty or missing is nothing. Anything else is
// not a count, and counts as none rather than as NaN.
function count(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : 0
  return Number.isFinite(n) && n > 0 ? n : 0
}
const has = (value: unknown): boolean => value !== null && value !== undefined && value !== ''
const rows = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.filter((each): each is Record<string, unknown> => typeof each === 'object' && each !== null) : [])

// The credits the account holds, read as the app does: the summary's credit groups where it has them, else its packages' cycle
// capacity added up (total, used); a package that gives only what is left is a balance with no share to show (`bags`, and its
// amount in `left`). Null where it holds nothing of the kind, which is no reading, not a balance of zero.
export function parseSummary(data: unknown): { plan: string | null; total: number; left: number; used: number; bags: number } | null {
  if (typeof data !== 'object' || data === null) return null
  const summary = data as Record<string, unknown>
  let total = 0
  let used = 0
  let bagged = 0
  let bags = 0
  const groups = rows(summary.CreditGroups).filter((group) => has(group.CycleTotalCapacity))
  for (const group of groups) { total += count(group.CycleTotalCapacity); used += count(group.CycleUsedCapacity) }
  for (const each of rows(summary.Packages)) {
    if (has(each.CycleTotalCapacity)) {
      if (!groups.length) { total += count(each.CycleTotalCapacity); used += count(each.CycleUsedCapacity) }
    } else if (has(each.CycleRemainCapacity)) {
      bagged += count(each.CycleRemainCapacity)
      bags++
    }
  }
  // What is left of a share is its total less what was used, never more than the total: the package's own remainder is the same
  // number where it is sent, and the groups carry none.
  let left = Math.max(0, total - used) + bagged
  if (!groups.length && total > 0) {
    let remain = 0
    for (const each of rows(summary.Packages)) if (has(each.CycleTotalCapacity)) remain += has(each.CycleRemainCapacity) ? Math.min(count(each.CycleTotalCapacity), count(each.CycleRemainCapacity)) : Math.max(0, count(each.CycleTotalCapacity) - count(each.CycleUsedCapacity))
    left = remain + bagged
  }
  if (total === 0 && bags === 0 && used === 0) return null
  const plan = typeof summary.SubscriptionPackageName === 'string' ? summary.SubscriptionPackageName.trim() : ''
  return { plan: plan || null, total, left, used, bags }
}

// What the service answered, as a shape only (the names of what is there, never its values): for the message of a reading that
// found no credits in it, so a difference from what this expects can be seen.
function shapeOf(data: unknown): string {
  if (typeof data !== 'object' || data === null) return typeof data
  const names = (value: Record<string, unknown>) => Object.keys(value).slice(0, 24).join(', ')
  const top = data as Record<string, unknown>
  const first = rows(top.Packages)[0]
  return `${names(top)}${first ? `；Packages 里每项有：${names(first)}` : ''}`
}

async function post(auth: CreditsAuth, path: string): Promise<z.infer<typeof Envelope>> {
  const answer = Envelope.safeParse(await fetchUsageJson(`${auth.origin}${path}`, headers(auth), '{}'))
  if (!answer.success) throw new UsageFetchError('request-failed', 'WorkBuddy 的回答无法识别')
  return answer.data
}

export type CreditsReading = Extract<UsageReading, { signedIn: true }> & { left: number; total: number }

// The balance as a monthly window of the credits used, so the quota readout and core's account switching see it as they see
// any other agent's. The reset time is not stated, so none is given. A 401 is the token having expired: UsageFetchError
// 'auth-expired', which the page says as such.
export async function creditsReading(auth: CreditsAuth): Promise<CreditsReading> {
  const answer = await post(auth, '/billing/meter/get-user-resource-summary')
  if (answer.code !== undefined && answer.code !== 0) throw new UsageFetchError('request-failed', `WorkBuddy 回了错误码 ${answer.code}${answer.msg ? `：${answer.msg}` : ''}`)
  const summary = parseSummary(answer.data)
  if (!summary) throw new UsageFetchError('request-failed', `WorkBuddy 的余额回答里没有认得出的积分包，无法读出余额。它回答的内容有：${shapeOf(answer.data)}`)
  // A balance with no share to show (a package that gives only what is left) has no window, but a spent one is a full window.
  if (summary.total === 0 && summary.left > 0) return { signedIn: true, plan: summary.plan, left: summary.left, total: 0, windows: [] }
  const window: UsageWindow = { kind: 'monthly', model: null, usedPercent: summary.total > 0 ? Math.min(100, Math.round((1 - summary.left / summary.total) * 1000) / 10) : 100, windowMinutes: 43200, resetsAt: null }
  return { signedIn: true, plan: summary.plan, left: summary.left, total: summary.total, windows: [window] }
}

export type CheckinStatus = { active: boolean; checkedIn: boolean; streakDays: number }
const Status = z.looseObject({ active: z.boolean().optional(), today_checked_in: z.boolean().optional(), todayCheckedIn: z.boolean().optional(), streak_days: z.number().optional() })

// Whether the check-in is running and today's is done; null where the answer is not one.
export async function checkinStatus(auth: CreditsAuth): Promise<CheckinStatus | null> {
  const answer = await post(auth, '/v2/billing/meter/checkin-activity-status')
  // 1001 is the day already claimed, said as the status's own code.
  if (answer.code === 1001) return { active: true, checkedIn: true, streakDays: 0 }
  if (answer.code !== undefined && answer.code !== 0) return null
  const status = Status.safeParse(answer.data).data
  return status ? { active: status.active ?? false, checkedIn: status.today_checked_in ?? status.todayCheckedIn ?? false, streakDays: status.streak_days ?? 0 } : null
}

// Only while the check-in runs and today's is not yet claimed.
export function checkinDue(status: CheckinStatus | null): boolean {
  return status !== null && status.active && !status.checkedIn
}

export type Claim = { claimed: true; credit: number; streakDays: number } | { claimed: false; reason: 'already-claimed' | 'not-eligible' | 'event-ended' }
const Claimed = z.looseObject({ credit: z.number().optional(), streak_days: z.number().optional() })
const NOT_CLAIMED: Record<number, 'already-claimed' | 'not-eligible' | 'event-ended'> = { 1001: 'already-claimed', 1002: 'not-eligible', 1003: 'event-ended' }

// Claims today's check-in, as the app's button does. 1001 already claimed, 1002 not eligible and 1003 ended are answers, not
// failures; any other code is one.
export async function claimCheckin(auth: CreditsAuth): Promise<Claim> {
  const answer = await post(auth, '/v2/billing/meter/daily-checkin')
  if (answer.code !== undefined && answer.code !== 0) {
    const reason = NOT_CLAIMED[answer.code]
    if (reason) return { claimed: false, reason }
    throw new UsageFetchError('request-failed', `WorkBuddy 的签到回了错误码 ${answer.code}${answer.msg ? `：${answer.msg}` : ''}`)
  }
  const claimed = Claimed.safeParse(answer.data).data
  return { claimed: true, credit: claimed?.credit ?? 0, streakDays: claimed?.streak_days ?? 0 }
}

// The agent's usage source, per account: what an account's token reads, by the folder it runs in. `auth` says which token that
// is: 'own' for the user's own account, which holds no key and so is not signed in; null for a key account that was given none,
// which has a balance nobody can read and shows none.
export function workbuddyUsage(auth: (home: string | undefined) => CreditsAuth | 'own' | null): (home?: string) => Promise<UsageReading> {
  return async (home) => {
    const found = auth(home)
    if (found === 'own') return { signedIn: false }
    if (found === null) return { signedIn: true, windows: [], plan: null }
    const { left: _left, total: _total, ...reading } = await creditsReading(found)
    return reading
  }
}
