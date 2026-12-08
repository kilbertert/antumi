import { create } from 'zustand'

// The screens keep calling push/pop/reset; React Navigation owns the native stack behind them.

export type Route =
  | { name: 'computers' }
  // link: a pairing link the app was opened with, paired at once.
  | { name: 'pair'; link?: string }
  | { name: 'conversations' }
  | { name: 'routine'; id: string }
  | { name: 'chat'; id: string }
  | { name: 'delegations'; id: string }
  | { name: 'agents' }
  | { name: 'agent'; id: string }
  | { name: 'handoff'; id: string }
  | { name: 'new' }
  | { name: 'quota'; target: string }
  | { name: 'tasks' }
  | { name: 'task'; id: string }
  | { name: 'newTask' }
  // app: opened from the computer list, so about the app alone, not the computer last connected.
  | { name: 'settings'; app?: boolean }

export type RouteName = Route['name']

// What React Navigation carries per screen. _rid links a native route back to the Route object
// that push() made, so code holding that object still recognises the screen after a state change.
export type RootParamList = {
  computers: undefined
  pair: { link?: string } | undefined
  conversations: undefined
  routine: { id: string }
  chat: { id: string }
  delegations: { id: string }
  agents: undefined
  agent: { id: string }
  handoff: { id: string }
  new: undefined
  quota: { target: string }
  tasks: undefined
  task: { id: string }
  newTask: undefined
  settings: { app?: boolean } | undefined
}

export type NativeRoute = { key: string; name: string; params?: Record<string, unknown> }

export type NavigationAdapter = {
  push(name: RouteName, params: Record<string, unknown>): void
  goBack(): boolean
  reset(routes: { name: RouteName; params: Record<string, unknown> }[]): void
}

export const useNavigation = create<{ stack: Route[] }>()(() => ({ stack: [{ name: 'computers' }] }))

let adapter: NavigationAdapter | null = null
let queued: (() => void)[] = []
let nextRid = 0
// A pushed Route object waiting for the native route that will carry it.
const pending = new Map<string, Route>()
// The object each surviving native route maps to, so its identity survives gesture-back.
const byKey = new Map<string, Route>()

function paramsOf(route: Route): Record<string, unknown> {
  const { name: _name, ...params } = route
  return params
}

function routeFrom(name: string, params: Record<string, unknown> | undefined): Route {
  const { _rid: _ignored, ...rest } = params ?? {}
  return { name, ...rest } as Route
}

function send(action: () => void): void {
  if (adapter) action()
  else queued.push(action)
}

export function setNavigationAdapter(next: NavigationAdapter | null): void {
  adapter = next
  if (!next) return
  const actions = queued
  queued = []
  for (const action of actions) action()
}

export function push(route: Route): void {
  const rid = `r${++nextRid}`
  pending.set(rid, route)
  useNavigation.setState((state) => ({ stack: [...state.stack, route] }))
  send(() => adapter!.push(route.name, { ...paramsOf(route), _rid: rid }))
}

// false when already at the bottom, for the back button to leave the app.
export function pop(): boolean {
  if (adapter) {
    if (!adapter.goBack()) return false
    useNavigation.setState((state) => ({ stack: state.stack.slice(0, -1) }))
    return true
  }
  // No native stack yet (a test, or the container is still mounting).
  const { stack } = useNavigation.getState()
  if (stack.length <= 1) return false
  useNavigation.setState({ stack: stack.slice(0, -1) })
  return true
}

export function reset(route: Route): void {
  const stack: Route[] = route.name === 'computers' ? [route] : [{ name: 'computers' }, route]
  const routes = stack.map((each) => {
    const rid = `r${++nextRid}`
    pending.set(rid, each)
    return { name: each.name, params: { ...paramsOf(each), _rid: rid } }
  })
  useNavigation.setState({ stack })
  send(() => adapter!.reset(routes))
}

// React Navigation's state, including a native back swipe, is the truth; mirror it here.
export function syncNativeRoutes(routes: NativeRoute[]): void {
  const live = new Set<string>()
  const stack: Route[] = []
  for (const native of routes) {
    live.add(native.key)
    let route = byKey.get(native.key)
    if (!route) {
      const rid = native.params?._rid
      route = (typeof rid === 'string' ? pending.get(rid) : undefined) ?? routeFrom(native.name, native.params)
      if (typeof rid === 'string') pending.delete(rid)
      byKey.set(native.key, route)
    }
    stack.push(route)
  }
  for (const key of byKey.keys()) if (!live.has(key)) byKey.delete(key)
  useNavigation.setState({ stack: stack.length > 0 ? stack : [{ name: 'computers' }] })
}
