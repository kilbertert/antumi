import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppBackend } from './app-backend'

const dirs: string[] = []

async function backend(): Promise<AppBackend> {
  const dir = await mkdtemp(join(tmpdir(), 'antumi-backend-'))
  dirs.push(dir)
  return new AppBackend({
    locationFile: join(dir, 'backend.json'),
    serversFile: join(dir, 'backend-servers.json'),
    privateHostFile: join(dir, 'browser-host.json'),
    version: '0.0.0',
    packaged: false,
    platform: 'darwin',
    resources: dir,
    nodeCache: join(dir, 'node')
  })
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('a kept server', () => {
  it('keeps its name when saved again without one, and loses it when emptied', async () => {
    const app = await backend()
    await app.setServerSaved({ host: 'dev@box', name: '生产机', saved: true })
    expect(app.serverName('dev@box')).toBe('生产机')
    await app.setServerSaved({ host: 'dev@box', saved: true })
    expect(app.serverName('dev@box')).toBe('生产机')
    await app.setServerSaved({ host: 'dev@box', name: '', saved: true })
    expect(app.serverName('dev@box')).toBeUndefined()
  })

  it('keeps the name while the server runs with shared storage', async () => {
    const app = await backend()
    await app.setServerSaved({ host: 'dev@box', name: '生产机', saved: true })
    await app.choose({ kind: 'ssh', host: 'dev@box', allowSharedStorage: true })
    expect(app.serverName('dev@box')).toBe('生产机')
  })
})
