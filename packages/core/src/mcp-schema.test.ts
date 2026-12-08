import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { CORE_FEATURES, SquadRun, createRpcClient, type RpcConnection } from '@antumi/protocol'
import { agentToolsOverCore, askCallerToolOverCore } from './mcp-agent-tools'
import { managementToolsOverCore } from './mcp-management-tools'
import { pullRequestToolsOverCore } from './mcp-pull-request-tools'
import { mcpInputSchema } from './mcp-schema'
import { sourceToolsOverCore } from './mcp-source-tools'
import { squadToolsOverCore } from './mcp-squad-tools'
import { taskCallToolsOverCore } from './mcp-task-call-tools'
import { teamToolsOverCore } from './mcp-team-tools'
import { workToolsOverCore } from './mcp-work-tools'

// Shared per-tool UTF-8 ceiling across all Zod-generated MCP toolsets (largest today is
// source_task_create at ~2.6 KB) to catch schema bloat before it crowds shared MCP budgets.
const MAX_ZOD_MCP_TOOL_BYTES = 2700

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`

describe('mcpInputSchema', () => {
  it('strips draft URI, redundant UUID regexes, and JS safe-integer bounds while keeping real constraints', () => {
    const schema = z.object({
      id: z.string().uuid(),
      code: z.string().regex(/^[a-z]+$/),
      every: z.number().int(),
      minute: z.number().int().min(0).max(59),
      nested: z.array(z.object({ refId: z.string().uuid().nullable() }))
    })
    const json = mcpInputSchema(schema)
    expect(json).not.toHaveProperty('$schema')
    expect(json).toMatchObject({
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        code: { type: 'string', pattern: '^[a-z]+$' },
        every: { type: 'integer' },
        minute: { type: 'integer', minimum: 0, maximum: 59 }
      }
    })
    const text = JSON.stringify(json)
    expect(text).not.toContain('ffffffff-ffff-ffff-ffff-ffffffffffff')
    expect(text).not.toContain(String(Number.MAX_SAFE_INTEGER))
    expect(text).not.toContain(String(Number.MIN_SAFE_INTEGER))
  })

  it('keeps every Zod-generated MCP tool compact under full core features', async () => {
    const Frame = z.object({ id: z.number(), method: z.string() })
    const conversationId = id(1)
    const answers: Record<string, unknown> = {
      'conversations.get': {
        id: conversationId, title: 'Main', titleLocked: false, agent: 'antigravity',
        workspacePath: '/repo', projectPaths: ['/repo'], managedWorkspace: false, sessionId: null,
        workspaceReadOnly: false, planOnly: false, archivedAt: null,
        chatOptions: { permissionMode: 'ask', model: null, effort: null },
        createdAt: 0, updatedAt: 0
      },
      'squads.roster': null
    }
    const client = createRpcClient((text) => {
      const frame = Frame.parse(JSON.parse(text))
      queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: answers[frame.method] ?? null })))
    })
    const rpc: RpcConnection = { ...client, features: [...CORE_FEATURES], close: () => {}, closed: new Promise(() => {}) }
    const withCore = async <T>(action: (connection: RpcConnection) => Promise<T>) => action(rpc)
    const squadRun = SquadRun.parse({
      id: id(5), taskId: 'task', leaderConversationId: conversationId, state: 'running',
      permissionMode: 'ask', allowBypass: false, summary: null, works: [], createdAt: 0, updatedAt: 0,
      squad: {
        id: id(7), name: 'Team', leaderId: id(2), archivedAt: null, createdAt: 0, updatedAt: 0,
        members: [
          { id: id(2), name: 'Lead', agent: 'claude', capability: 'readOnly' },
          { id: id(3), name: 'Dev', agent: 'codex', capability: 'develop' }
        ]
      }
    })
    const allTools = [
      ...agentToolsOverCore(withCore, conversationId, CORE_FEATURES),
      ...askCallerToolOverCore(withCore, conversationId),
      ...taskCallToolsOverCore(withCore, conversationId, CORE_FEATURES),
      ...teamToolsOverCore(withCore, conversationId, CORE_FEATURES),
      ...await managementToolsOverCore(withCore, conversationId),
      ...sourceToolsOverCore(withCore, conversationId, { tasks: true, audience: 'issue' }),
      ...sourceToolsOverCore(withCore, conversationId, { tasks: false, audience: 'chat' }),
      ...squadToolsOverCore(withCore, conversationId, squadRun),
      ...pullRequestToolsOverCore(withCore, conversationId),
      ...workToolsOverCore(withCore, conversationId)
    ]
    expect(allTools.length).toBeGreaterThanOrEqual(40)
    for (const entry of allTools) {
      const serialized = JSON.stringify({ name: entry.spec.name, description: entry.spec.description, parameters: entry.spec.inputSchema })
      expect(Buffer.byteLength(serialized), entry.spec.name).toBeLessThan(MAX_ZOD_MCP_TOOL_BYTES)
      expect(serialized, entry.spec.name).not.toContain('"$schema"')
      expect(serialized, entry.spec.name).not.toContain('ffffffff-ffff-ffff-ffff-ffffffffffff')
    }
  })
})
