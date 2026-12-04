import type { AcpDialect } from '../acp/acp-dialect'
import { codebuddyDialect } from '../codebuddy/codebuddy-dialect'

// What the CLI states for a model's cost, "x0.29 credits": the multiplier of the credits a turn costs, which is what a
// user compares models by. Null for any other words.
export function creditRate(words: unknown): string | null {
  return typeof words === 'string' ? /^\s*(x\d+(?:\.\d+)?)\s*credits?\s*$/i.exec(words)?.[1]?.toLowerCase() ?? null : null
}

// An account with nothing left, as the CLI's own classifier lists them (its quota-stop patterns, 2.176.0): "exceeded your current
// quota", "insufficient_quota", "credit balance is too low", "billing_hard_limit_reached", "quota exhausted", "no available /
// insufficient credits", "credits exhausted", 额度已用尽 / 额度用尽 / 额度不足. Not the rest of what that classifier also counts
// as retryable ("rate limit", "too many requests", "overloaded", "capacity exceeded", 请求限流): those lift in seconds, and
// another account would not be the fix. It gives no reset time.
const OUT_OF_CREDITS = new RegExp([
  String.raw`exceeded your current quota`, String.raw`\binsufficient_quota\b`, String.raw`credit balance is too low`, String.raw`\bbilling_hard_limit_reached\b`,
  String.raw`\bquota (?:exhausted|exceeded)\b`, String.raw`\b(?:no available|insufficient) credits?\b`, String.raw`\bcredits? exhausted\b`,
  '额度已?用尽', '额度已用完', '额度不足', '积分已?用[尽完]'
].join('|'), 'i')
export function workbuddyUsageLimit(message: string): { resetsAt: number | null } | null {
  return OUT_OF_CREDITS.test(message) ? { resetsAt: null } : null
}

// WorkBuddy runs on the published CodeBuddy Code CLI (`codebuddy --acp`): its modes, tools, plan review, subagents,
// steering and rewind are CodeBuddy's, so it is that dialect, with the credits of its own site read from each model.
export const workbuddyDialect: AcpDialect = {
  ...codebuddyDialect,
  name: 'WorkBuddy',
  idPrefix: 'workbuddy',
  usageLimit: workbuddyUsageLimit,
  // A model's credit multiplier and window are in its _meta (credits, maxInputTokens), not where the standard puts them.
  modelMeta: (meta) => ({ costRate: creditRate((meta as { credits?: unknown } | null)?.credits), contextWindow: Number.isInteger((meta as { maxInputTokens?: unknown } | null)?.maxInputTokens) ? (meta as { maxInputTokens: number }).maxInputTokens : null })
}
