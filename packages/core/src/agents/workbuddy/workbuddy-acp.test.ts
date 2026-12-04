import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ChatItem } from '@antumi/protocol'
import type { ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from '../acp/acp-driver'
import { workbuddyDialect, workbuddyUsageLimit, creditRate } from './workbuddy-dialect'

const Frame = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional(), result: z.unknown().optional() })
const Record = z.object({ dir: z.enum(['in', 'out']), at: z.number(), frame: Frame })
const recording = readFileSync(new URL('./fixtures/workbuddy-session.jsonl', import.meta.url), 'utf8').trim().split('\n').map((line) => Record.parse(JSON.parse(line)))
const options: ChatStageOptions = { cwd: '/work', extraDirs: [], resume: null }
const items = <K extends ChatItem['kind']>(driver: AcpDriver, kind: K) => driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)

describe('WorkBuddy on the published CodeBuddy CLI', () => {
  it('opens its session in the five CodeBuddy modes and lists each model with its credit multiplier and window', () => {
    const driver = new AcpDriver(workbuddyDialect, 'stage', options)
    recording.forEach((record) => driver.apply(record))
    expect(driver.failure()).toBeNull()
    const state = items(driver, 'state').at(-1)!
    expect(state).toMatchObject({ permissionMode: 'ask', permissionModes: ['ask', 'acceptEdits', 'plan', 'auto', 'bypass'], model: 'hy4-preview' })
    // The multiplier the CLI states for each model, and the most it takes at once.
    expect(state.models.map((model) => [model.id, model.costRate, model.contextWindow])).toEqual([
      ['hy4-preview', 'x0.29', 1_000_000], ['hy3', 'x0.00', 192_000], ['deepseek-v4.1-flash', 'x0.03', 1_000_000], ['glm-5.3', 'x0.79', 1_000_000], ['kimi-k3-2', 'x1.62', 1_000_000]
    ])
  })

  it('ends a turn stopped by the account running out of credits as a usage limit, which core moves off to another account', () => {
    const driver = new AcpDriver(workbuddyDialect, 'stage', options)
    recording.forEach((record) => driver.apply(record))
    const stop = (message: string) => {
      const next = new AcpDriver(workbuddyDialect, 'stage', options)
      recording.forEach((record) => next.apply(record))
      const prompt = next.send('go')
      next.apply({ dir: 'out', at: 5, frame: prompt.logged })
      next.apply({ dir: 'in', at: 6, frame: { jsonrpc: '2.0', id: (prompt.logged as { id: string }).id, error: { code: -32603, message } } })
      return next
    }
    const spent = stop('Quota exceeded: credit exhausted')
    expect(items(spent, 'turn').at(-1)).toMatchObject({ state: 'failed' })
    expect(items(spent, 'usageLimit')).toMatchObject([{ status: 'waiting', resetsAt: null, message: expect.stringContaining('credit exhausted') }])
    const chinese = stop('额度已用尽，请前往控制台充值')
    expect(items(chinese, 'usageLimit')).toHaveLength(1)
    for (const message of ['Too many requests, please retry later', 'model overloaded']) {
      const failed = stop(message)
      expect(items(failed, 'turn').at(-1)).toMatchObject({ state: 'failed' })
      expect(items(failed, 'usageLimit')).toHaveLength(0)
    }
  })

  it('reads a credit multiplier from its words and nothing else', () => {
    expect(creditRate('x0.29 credits')).toBe('x0.29')
    expect(creditRate('x1.62 credits')).toBe('x1.62')
    expect(creditRate('x0.00 credits')).toBe('x0.00')
    expect(creditRate('x2 credits')).toBe('x2')
    expect(creditRate('')).toBeNull()
    expect(creditRate(null)).toBeNull()
    expect(creditRate('Fast and cheap')).toBeNull()
    // Only the multiplier in the CLI's own words: a version, a size or a price with an x in it is not one.
    expect(creditRate('Hy3 x0.29 credits per turn')).toBeNull()
    expect(creditRate('max4x faster')).toBeNull()
    expect(creditRate('x0.29')).toBeNull()
  })

  it('takes a turn ended by the account running out of credits as a usage limit, and a rate limit as a plain failure', () => {
    // Its own words for an account with nothing left (the CLI's error classifier), in either language.
    // The ones in the CLI's own list of quota stops (2.176.0): exceeded your current quota, insufficient_quota, credit balance is too
    // low, billing_hard_limit_reached, quota exhausted, no available / insufficient credits, credits exhausted, 额度已用尽, 额度不足.
    for (const message of ['no available credits', 'insufficient credits', 'Quota exceeded: credit exhausted', 'quota exhausted', 'credits exhausted', '额度已用尽', '额度用尽', '额度不足',
      'You exceeded your current quota, please check your plan', 'insufficient_quota', 'Your credit balance is too low to access the API', 'billing_hard_limit_reached', '额度已用完，请充值', '积分已用完']) {
      expect(workbuddyUsageLimit(message), message).toEqual({ resetsAt: null })
    }
    // A rate limit lifts in seconds: no reason to leave the account.
    for (const message of ['Too many requests', 'rate limit exceeded, retry later', 'model overloaded', 'capacity exceeded', '请求限流', 'network error', 'quota for this tool call']) {
      expect(workbuddyUsageLimit(message), message).toBeNull()
    }
  })
})
