import { z } from 'zod'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function compactObject(object: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const isUuid = object.format === 'uuid'
  for (const [key, value] of Object.entries(object)) {
    if (key === '$schema') continue
    if (key === 'pattern' && isUuid) continue
    if ((key === 'minimum' && value === Number.MIN_SAFE_INTEGER) || (key === 'maximum' && value === Number.MAX_SAFE_INTEGER)) continue
    out[key] = compactValue(value)
  }
  return out
}

function compactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactValue)
  if (isRecord(value)) return compactObject(value)
  return value
}

// Strips verbose JSON Schema boilerplate (draft URI, Zod's 174-byte UUID regex alongside format:uuid,
// and JS safe-integer bounds) so MCP hosts with per-tool or total schema size caps do not drop tools.
// Runtime validation still runs against the original Zod schema.
export function mcpInputSchema(schema: z.ZodType): Record<string, unknown> {
  return compactObject(z.toJSONSchema(schema))
}
