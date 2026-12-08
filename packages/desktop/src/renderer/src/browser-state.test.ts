import { beforeEach, describe, expect, it } from 'vitest'
import { Task, type BrowserTab } from '@antumi/protocol'
import { ALL_TABS, browserPanelScope, dockScope, fileUrl, firstBrowserCall, focusBrowserTab, receiveAllBrowserTabs, receiveBrowserTabs, selectAfter, selectBrowserTab, useBrowserDetour, useBrowserTabs, USER_TABS } from './browser-state'
import { openConversationDraft, selectConversation, selectTask, useCore } from './core-store'

const tab = (id: string, active = false): BrowserTab => ({ id, conversationId: 'c', url: 'http://localhost/', title: '', loading: false, active, userDriving: false, agentActing: false, viewport: null, createdAt: 1 })

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  useBrowserTabs.setState({}, true)
  useBrowserDetour.setState({ detour: null })
})

describe('selectAfter', () => {
  it('keeps the selection while its tab is open, else follows the agent, else the newest', () => {
    expect(selectAfter(undefined, [tab('a'), tab('b', true)]).selectedId).toBe('b')
    expect(selectAfter({ tabs: [], selectedId: 'a' }, [tab('a'), tab('b', true)]).selectedId).toBe('a')
    expect(selectAfter({ tabs: [], selectedId: 'gone' }, [tab('a'), tab('b')]).selectedId).toBe('b')
    expect(selectAfter({ tabs: [], selectedId: 'a' }, []).selectedId).toBeNull()
  })
})

describe('the scope of every tab', () => {
  it('keeps the user\'s own tabs and each conversation\'s apart, and all of them together', () => {
    receiveAllBrowserTabs([{ ...tab('a'), conversationId: 'c1' }, { ...tab('u'), conversationId: null }])
    expect(useBrowserTabs.getState()['c1']?.tabs.map((each) => each.id)).toEqual(['a'])
    expect(useBrowserTabs.getState()[USER_TABS]?.tabs.map((each) => each.id)).toEqual(['u'])
    expect(useBrowserTabs.getState()[ALL_TABS]?.tabs.map((each) => each.id)).toEqual(['a', 'u'])
    receiveBrowserTabs('c1', [])
    expect(useBrowserTabs.getState()[ALL_TABS]?.tabs.map((each) => each.id)).toEqual(['u'])
    expect(useBrowserTabs.getState()[ALL_TABS]?.selectedId).toBe('u')
  })
})

describe('the docked browser follows navigation', () => {
  const selectedTab = () => useBrowserTabs.getState()[browserPanelScope(useCore.getState())]?.selectedId ?? null

  it('restores the selected tab across conversation and development entries', () => {
    const task = Task.parse({ id: 'task', title: 'Task', details: '', status: 'running', agent: 'claude', repos: [], dependsOn: [], conversationId: 'task-chat', createdAt: 0, updatedAt: 0 })
    useCore.setState({ tasks: { [task.id]: task } })
    const tabs = [tab('first', true), tab('second'), { ...tab('task-page', true), conversationId: 'task-chat' }]
    receiveAllBrowserTabs(tabs)
    selectConversation('c')
    expect(selectedTab()).toBe('first')
    selectBrowserTab('c', 'second')
    selectTask(task.id)
    expect(selectedTab()).toBe('task-page')
    selectConversation('without-tabs')
    expect(selectedTab()).toBeNull()
    receiveBrowserTabs('task-chat', [{ ...tab('background'), conversationId: 'task-chat' }])
    expect(selectedTab()).toBeNull()
    receiveAllBrowserTabs(tabs)
    selectConversation('c')
    expect(selectedTab()).toBe('second')
    openConversationDraft()
    expect(selectedTab()).toBeNull()
  })

  it('keeps a personal tab selected only where the user chose it', () => {
    selectConversation('c')
    focusBrowserTab('personal')
    receiveBrowserTabs(null, [{ ...tab('personal'), conversationId: null }])
    expect(selectedTab()).toBe('personal')
    selectConversation('other')
    expect(selectedTab()).toBeNull()
    selectConversation('c')
    expect(selectedTab()).toBe('personal')
    receiveBrowserTabs(null, [])
    expect(selectedTab()).toBeNull()
  })

  it('applies a delayed tab selection to its owner even after the user switches away', () => {
    selectConversation('c')
    focusBrowserTab('requested')
    selectConversation('other')
    receiveBrowserTabs('c', [tab('active', true), tab('requested')])
    expect(selectedTab()).toBeNull()
    selectConversation('c')
    expect(selectedTab()).toBe('requested')
  })

  it('shows another chat\'s tab asked for by name until the user moves on', () => {
    receiveAllBrowserTabs([tab('mine'), { ...tab('theirs'), conversationId: 'x' }])
    selectConversation('c')
    focusBrowserTab('theirs')
    expect(dockScope(useCore.getState())).toBe('x')
    expect(useBrowserTabs.getState()['x']?.selectedId).toBe('theirs')
    selectConversation('other')
    selectConversation('c')
    expect(dockScope(useCore.getState())).toBe('c')
    expect(selectedTab()).toBe('mine')
  })
})

describe('firstBrowserCall', () => {
  it('names the first browser call still running, and nothing for finished history', () => {
    expect(firstBrowserCall([{ kind: 'tool', name: 'mcp__antumi__browser_navigate', status: 'done', stageId: 's', id: 't:1' }])).toBeNull()
    expect(firstBrowserCall([{ kind: 'tool', name: 'Bash', status: 'running', stageId: 's', id: 't:1' }, { kind: 'tool', name: 'antumi.browser_click', status: 'running', stageId: 's', id: 't:2' }])).toBe('s/t:2')
  })
})

describe('fileUrl', () => {
  it('names a local file the way the browser opens it, keeping a # or a space part of the name', () => {
    expect(fileUrl('/tmp/demo/index.html')).toBe('file:///tmp/demo/index.html')
    expect(fileUrl('/Users/me/My Site/#1.html')).toBe('file:///Users/me/My%20Site/%231.html')
    expect(fileUrl('C:\\Users\\me\\My Site\\index.html')).toBe('file:///C:/Users/me/My%20Site/index.html')
  })
})
