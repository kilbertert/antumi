import { beforeEach, describe, expect, it, vi } from 'vitest'

let nav: typeof import('./navigation')
let pushed: { name: string; params: Record<string, unknown> }[]
let resets: { name: string; params: Record<string, unknown> }[][]
let canGoBack: boolean

beforeEach(async () => {
  vi.resetModules()
  pushed = []
  resets = []
  canGoBack = true
  nav = await import('./navigation')
  nav.setNavigationAdapter({
    push: (name, params) => pushed.push({ name, params }),
    goBack: () => canGoBack,
    reset: (routes) => resets.push(routes)
  })
})

describe('the native navigation bridge', () => {
  it('keeps the pushed route object once the native route appears', () => {
    const chat = { name: 'chat', id: 'c1' } as const
    nav.push(chat)
    expect(nav.useNavigation.getState().stack.at(-1)).toBe(chat)
    expect(pushed[0]).toMatchObject({ name: 'chat', params: { id: 'c1' } })
    const rid = String(pushed[0]?.params._rid)
    nav.syncNativeRoutes([
      { key: 'root', name: 'computers' },
      { key: 'chat-key', name: 'chat', params: { id: 'c1', _rid: rid } }
    ])
    expect(nav.useNavigation.getState().stack.at(-1)).toBe(chat)
  })

  it('drops the route after a native back swipe', () => {
    const chat = { name: 'chat', id: 'c1' } as const
    nav.push(chat)
    const rid = String(pushed[0]?.params._rid)
    nav.syncNativeRoutes([{ key: 'root', name: 'computers' }, { key: 'chat-key', name: 'chat', params: { id: 'c1', _rid: rid } }])
    nav.syncNativeRoutes([{ key: 'root', name: 'computers' }])
    const stack = nav.useNavigation.getState().stack
    expect(stack).toHaveLength(1)
    expect(stack[0]?.name).toBe('computers')
  })

  it('resets to the computer list plus the target screen', () => {
    const task = { name: 'task', id: 't1' } as const
    nav.reset(task)
    expect(resets[0]?.map((route) => route.name)).toEqual(['computers', 'task'])
    expect(nav.useNavigation.getState().stack.at(-1)).toBe(task)
  })

  it('asks the native stack whether it can go back', () => {
    expect(nav.pop()).toBe(true)
    canGoBack = false
    expect(nav.pop()).toBe(false)
  })

  it('queues actions while the navigator is unmounted', () => {
    nav.setNavigationAdapter(null)
    const chat = { name: 'chat', id: 'c1' } as const
    nav.push(chat)
    expect(pushed).toHaveLength(0)
    nav.setNavigationAdapter({
      push: (name, params) => pushed.push({ name, params }),
      goBack: () => canGoBack,
      reset: (routes) => resets.push(routes)
    })
    expect(pushed[0]).toMatchObject({ name: 'chat', params: { id: 'c1' } })
  })
})
