import { describe, expect, it } from 'vitest'
import { UsageFetchError } from '../../usage-source'
import { WorkbuddyCheckins, type CheckinAccount } from './workbuddy-checkin'
import type { CheckinStatus, Claim, CreditsAuth } from './workbuddy-credits'

const auth = (id: string): CreditsAuth => ({ origin: 'https://www.workbuddy.cn', token: `t-${id}`, userId: `u-${id}` })
const DAY = 24 * 60 * 60_000
const at = (day: number, hour = 9) => Date.UTC(2026, 11, day, hour, 0, 0)

function harness(accounts: CheckinAccount[], statuses: Record<string, CheckinStatus | null | Error> = {}, claims: Record<string, Claim | Error> = {}) {
  const log: string[] = []
  const notes: Array<[string, string]> = []
  let now = at(2)
  const checkins = new WorkbuddyCheckins({
    accounts: () => accounts,
    status: async (a) => { log.push(`status ${a.token}`); const r = statuses[a.token] ?? { active: true, checkedIn: false, streakDays: 1 }; if (r instanceof Error) throw r; return r },
    claim: async (a) => { log.push(`claim ${a.token}`); const r = claims[a.token] ?? { claimed: true as const, credit: 10, streakDays: 2 }; if (r instanceof Error) throw r; return r },
    note: (id, text) => notes.push([id, text]),
    now: () => now,
    // Local midnight is the service's day for a China account: its day, as Asia/Shanghai counts it.
    timezone: 'Asia/Shanghai'
  })
  return { checkins, log, notes, setNow: (value: number) => { now = value } }
}
const on = (id: string): CheckinAccount => ({ id, auth: auth(id), claims: true })

describe('WorkBuddy’s daily check-in, claimed for accounts the user turned it on for', () => {
  it('claims an account’s day once, and does not ask again that day', async () => {
    const h = harness([on('a')])
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
    expect(h.notes).toEqual([['a', '已签到，得 10 积分，连续 2 天']])
    h.log.length = 0
    await h.checkins.run()
    await h.checkins.run()
    expect(h.log).toEqual([])
    // The next day it claims again.
    h.setNow(at(2) + DAY)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
  })

  it('touches no account the user did not turn it on for, or that holds no token', async () => {
    const h = harness([{ id: 'off', auth: auth('off'), claims: false }, { id: 'none', auth: null, claims: true }, on('yes')])
    await h.checkins.run()
    expect(h.log).toEqual(['status t-yes', 'claim t-yes'])
  })

  it('claims only when the status says it is due: not when the day is already done or the activity is not running', async () => {
    const h = harness([on('done'), on('idle')], { 't-done': { active: true, checkedIn: true, streakDays: 5 }, 't-idle': { active: false, checkedIn: false, streakDays: 0 } })
    await h.checkins.run()
    expect(h.log).toEqual(['status t-done', 'status t-idle'])
    // A day already done is the day done: not asked again.
    h.log.length = 0
    await h.checkins.run()
    expect(h.log).toEqual(['status t-idle'])
  })

  it('says a token that has expired, once, and does not hammer the service with it', async () => {
    const h = harness([on('a')], { 't-a': new UsageFetchError('auth-expired', 'x') })
    await h.checkins.run()
    await h.checkins.run()
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a'])
    expect(h.notes).toEqual([['a', '令牌已过期，没有签到：请在设置 → 账号里重新填写']])
    // The same account given a token that is refused too says so again, once: it is a new token, a new thing to tell.
    const accounts: CheckinAccount[] = [{ id: 'a', auth: auth('a'), claims: true }]
    const twice = harness(accounts, { 't-a': new UsageFetchError('auth-expired', 'x'), 't-a2': new UsageFetchError('auth-expired', 'x') })
    await twice.checkins.run()
    await twice.checkins.run()
    accounts[0] = { id: 'a', auth: auth('a2'), claims: true }
    await twice.checkins.run()
    await twice.checkins.run()
    expect(twice.notes).toHaveLength(2)
    expect(twice.log).toEqual(['status t-a', 'status t-a2'])
    // A token given again is another token: it is tried.
    const again = harness([{ id: 'a', auth: auth('a2'), claims: true }])
    await again.checkins.run()
    expect(again.log).toEqual(['status t-a2', 'claim t-a2'])
  })

  it('counts the day in the service’s zone, not the machine’s: 23:00 and 00:30 in Shanghai are two days, 90 minutes apart', async () => {
    // 15:00 UTC on the 2nd is 23:00 on the 2nd in Shanghai; 16:00 UTC is 00:00 on the 3rd there, though still the 2nd in UTC.
    const late = Date.UTC(2026, 11, 2, 15, 0, 0)
    const h = harness([on('a')])
    h.setNow(late)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
    // 23:30 there: the same day, so nothing is asked.
    h.log.length = 0
    h.setNow(late + 30 * 60_000)
    await h.checkins.run()
    expect(h.log).toEqual([])
    // 00:30 there, the 3rd: a new day, though the machine on UTC still reads the 2nd.
    h.setNow(late + 90 * 60_000)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'claim t-a'])
  })

  it('tries again later after a failure that is not the token’s, but not within the same few minutes', async () => {
    const h = harness([on('a')], { 't-a': new UsageFetchError('request-failed', 'down') })
    await h.checkins.run()
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a'])
    h.setNow(at(2) + 11 * 60_000)
    await h.checkins.run()
    expect(h.log).toEqual(['status t-a', 'status t-a'])
  })

  it('takes a claim the service says is already done or not open as the day settled, not as a failure', async () => {
    const h = harness([on('a')], {}, { 't-a': { claimed: false, reason: 'already-claimed' } })
    await h.checkins.run()
    h.log.length = 0
    await h.checkins.run()
    expect(h.log).toEqual([])
    expect(h.notes).toEqual([['a', '今天已经签到过了']])
  })

  it('asks the service again after a restart, which says the day is done, so a day is never claimed twice', async () => {
    const first = harness([on('a')])
    await first.checkins.run()
    const second = harness([on('a')], { 't-a': { active: true, checkedIn: true, streakDays: 2 } })
    await second.checkins.run()
    expect(second.log).toEqual(['status t-a'])
  })
})
