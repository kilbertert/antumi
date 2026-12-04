import type { AgentKind } from '@antumi/protocol'
import type { AccountDeps, AgentAccountStore } from '../../agent-accounts'
import type { UsageReading } from '../../usage-source'
import { requireCodebuddy } from '../codebuddy/codebuddy-cli'
import { setWorkbuddyAccountOfSite, setWorkbuddyPlugins } from './workbuddy-adapter'
import { WorkbuddyCheckins } from './workbuddy-checkin'
import { checkinStatus, claimCheckin, workbuddyUsage } from './workbuddy-credits'
import { codebuddyPluginCli, WorkbuddyPlugins } from './workbuddy-plugins'
import { beginSignIn, clientHeaders, completeSignIn, renewSession, SIGN_IN_SITES } from './workbuddy-signin'

// What core runs for WorkBuddy beside its chats, put together in one place so core's start names no agent: the plugin store, the
// balance read per account, the browser sign-in the account store signs in and renews with, and (once started) the day's check-in
// and the renewal that keeps sign-ins alive.

const AGENT: AgentKind = 'workbuddy'
const RENEW_EVERY_MS = 30 * 60_000
const CHECKIN_AFTER_MS = 30_000
const CHECKIN_EVERY_MS = 10 * 60_000

type Accounts = Pick<AgentAccountStore, 'homes' | 'list' | 'creditsAuth' | 'renewCredits' | 'claimsCheckin'>

export function workbuddyServices(deps: {
  pluginStore: string
  // Asked late: the account store is made after what this gives it.
  accounts(): Accounts
  // An account's balance is worth reading again (its check-in was claimed).
  balanceChanged(account: string): void
}) {
  const plugins = new WorkbuddyPlugins(deps.pluginStore, codebuddyPluginCli(deps.pluginStore, requireCodebuddy))
  const site = (edition: string) => {
    const found = SIGN_IN_SITES[edition]
    if (!found) throw new Error(`WorkBuddy 没有 ${edition} 这个版本`)
    return found
  }
  // The folder an account runs in names the account, and the account store holds its token.
  const accountAt = (home: string | undefined) => deps.accounts().homes().find((entry) => entry.agent === AGENT && entry.home === home)
  const own = () => deps.accounts().list().accounts.filter((account) => account.agent === AGENT)
  const read = workbuddyUsage((home) => {
    if (home === undefined) return 'own'
    const account = accountAt(home)
    return account ? deps.accounts().creditsAuth(AGENT, account.id) : null
  })
  const browserSignIn: NonNullable<AccountDeps['browserSignIn']> = {
    begin: (edition) => beginSignIn(site(edition)),
    complete: (edition, state) => completeSignIn(site(edition), state),
    renew: (edition, session, now) => renewSession(site(edition), session, now),
    headers: (edition, session) => clientHeaders(site(edition), session)
  }
  return {
    agent: AGENT,
    plugins,
    browserSignIn,
    // A browser sign-in due for renewal is renewed before its balance is read, so the read does not meet an expired token.
    async usage(home?: string): Promise<UsageReading> {
      const account = accountAt(home)
      if (account) await deps.accounts().renewCredits(AGENT, account.id)
      return read(home)
    },
    // Once the accounts are loaded.
    start(): void {
      setWorkbuddyPlugins(plugins)
      // An imported WorkBuddy app session continues on a signed-in account of its own site: the active one when it is, else the first.
      setWorkbuddyAccountOfSite((edition) => {
        const active = deps.accounts().list().active[AGENT]
        const ofSite = own().filter((account) => account.edition === edition && account.signedIn)
        return (ofSite.find((account) => account.id === active) ?? ofSite[0])?.id ?? null
      })
      // The day's check-in, for the accounts the user turned it on for: asked a little after start and then every ten minutes, which
      // settles each account once a day (the service's day is Shanghai's).
      const checkins = new WorkbuddyCheckins({
        accounts: () => own().map((account) => ({ id: account.id, auth: deps.accounts().creditsAuth(AGENT, account.id), claims: deps.accounts().claimsCheckin(AGENT, account.id) })),
        status: checkinStatus,
        claim: claimCheckin,
        note: (id, text) => { console.log(`[antumi-core] workbuddy check-in ${id}: ${text}`); deps.balanceChanged(id) },
        now: Date.now,
        timezone: 'Asia/Shanghai'
      })
      const checkin = () => void checkins.run().catch((error: unknown) => console.error('[antumi-core] workbuddy check-in failed', error))
      // Browser sign-ins are kept alive in the background too, so one nobody reads for a while does not run out its refresh token.
      const renew = async () => { for (const account of own()) await deps.accounts().renewCredits(AGENT, account.id) }
      setInterval(() => void renew().catch((error: unknown) => console.error('[antumi-core] workbuddy renewal failed', error)), RENEW_EVERY_MS).unref()
      setTimeout(checkin, CHECKIN_AFTER_MS).unref()
      setInterval(checkin, CHECKIN_EVERY_MS).unref()
    }
  }
}
