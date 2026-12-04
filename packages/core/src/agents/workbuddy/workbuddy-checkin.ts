import { UsageFetchError } from '../../usage-source'
import { checkinDue, type CheckinStatus, type Claim, type CreditsAuth } from './workbuddy-credits'

// The accounts the user turned the day's check-in on for, claimed once a day each. It does what the app's button does, with the
// token the user gave the account: asks the service whether the day is open and unclaimed, and claims only then.

export type CheckinAccount = { id: string; auth: CreditsAuth | null; claims: boolean }

export type CheckinDeps = {
  accounts(): CheckinAccount[]
  status(auth: CreditsAuth): Promise<CheckinStatus | null>
  claim(auth: CreditsAuth): Promise<Claim>
  // What happened, for the account's row to say.
  note(account: string, text: string): void
  now(): number
  // The service's day: the one a China account's check-in is counted in.
  timezone: string
}

const RETRY_AFTER_MS = 10 * 60_000

export class WorkbuddyCheckins {
  // The day each account was settled for (claimed, or the service said it is done or not open), and the token it was tried with.
  private readonly settled = new Map<string, string>()
  // An account whose token was refused, with that token: not tried again until another is given.
  private readonly refused = new Map<string, string>()
  private readonly failedAt = new Map<string, number>()

  constructor(private readonly deps: CheckinDeps) {}

  private day(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.deps.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(this.deps.now())
  }

  async run(): Promise<void> {
    const today = this.day()
    for (const account of this.deps.accounts()) {
      if (!account.claims || !account.auth) continue
      if (this.settled.get(account.id) === today) continue
      if (this.refused.get(account.id) === account.auth.token) continue
      const failed = this.failedAt.get(account.id)
      if (failed !== undefined && this.deps.now() - failed < RETRY_AFTER_MS) continue
      await this.one(account.id, account.auth, today)
    }
  }

  private async one(id: string, auth: CreditsAuth, today: string): Promise<void> {
    try {
      const status = await this.deps.status(auth)
      if (!checkinDue(status)) {
        // Done already today, or not running: nothing to claim. A day that is done stays done; one that is not running is asked
        // again at the next run, since it may open.
        if (status?.checkedIn) this.settled.set(id, today)
        this.failedAt.delete(id)
        return
      }
      const claim = await this.deps.claim(auth)
      this.failedAt.delete(id)
      if (claim.claimed) {
        this.settled.set(id, today)
        this.deps.note(id, `已签到，得 ${claim.credit} 积分，连续 ${claim.streakDays} 天`)
      } else {
        this.settled.set(id, today)
        this.deps.note(id, claim.reason === 'already-claimed' ? '今天已经签到过了' : claim.reason === 'event-ended' ? '签到活动已结束' : '这个账号不在签到活动范围内')
      }
    } catch (error) {
      if (error instanceof UsageFetchError && error.code === 'auth-expired') {
        if (this.refused.get(id) !== auth.token) this.deps.note(id, '令牌已过期，没有签到：请在设置 → 账号里重新填写')
        this.refused.set(id, auth.token)
        return
      }
      this.failedAt.set(id, this.deps.now())
    }
  }
}
