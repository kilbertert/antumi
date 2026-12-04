import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, type ModelProvider, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { draftOf, draftOfPreset, ProviderForm } from './ModelProviderSettings'

vi.mock('zustand', async (original) => {
  const actual = await original<typeof import('zustand')>()
  return { ...actual, create: <T>() => (initializer: StateCreator<T>) => {
    const store = actual.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

function connect(features: string[]): void {
  const rpc: RpcConnection = { ...createRpcClient(() => {}), features, close() {}, closed: new Promise(() => {}) }
  useCore.setState({ ...useCore.getInitialState(), connection: 'connected', rpc }, true)
}

const geminiProvider = (): ModelProvider => ({
  id: 'gemini-custom',
  name: 'Gemini',
  preset: 'custom',
  anthropic: null,
  openai: null,
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com' },
  models: [{ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'gemini-2.5-pro',
  smallModel: 'gemini-2.5-pro',
  agents: ['antigravity'],
  headers: {},
  smallJobs: 'provider',
  hasKey: true,
  revision: 1,
  createdAt: 1,
  updatedAt: 1
})

beforeEach(() => {
  setLocale('zh-CN')
})

describe('ModelProviderSettings Gemini support', () => {
  it('enables fetching models and saving for a Gemini-only custom provider when core supports it', () => {
    connect(['model-providers', 'model-provider-models', 'model-provider-gemini'])
    const html = renderToStaticMarkup(createElement(ProviderForm, { initial: draftOf(geminiProvider()), onDone() {} }))
    expect(html).toContain('Gemini API 地址')
    expect(html).toContain('placeholder="https://generativelanguage.googleapis.com"')
    expect(html).toContain('x-goog-api-key')
    expect(html).toContain('Authorization: Bearer')
    expect(html).toContain('跟随全局代理')
    expect(html).toContain('直连（绕过代理）')
    expect(html).toContain('可能无法切换：gemini-2.5-pro')
    expect(html).toContain('<button type="button" class="link-button">从接口获取模型</button>')
    expect(html).toContain('<input type="checkbox" checked=""/>Antigravity')
    expect(html).toContain('<button type="submit" class="button primary">保存并测试</button>')
  })

  it('omits the non-builtin Antigravity model hint when all models are built-in agy IDs', () => {
    connect(['model-providers', 'model-provider-models', 'model-provider-gemini'])
    const html = renderToStaticMarkup(createElement(ProviderForm, {
      initial: draftOf({
        ...geminiProvider(),
        models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', contextWindow: null, maxOutput: null, efforts: [] }],
        defaultModel: 'gemini-4-neon',
        smallModel: 'gemini-4-neon'
      }),
      onDone() {}
    }))
    expect(html).not.toContain('可能无法切换')
  })

  it('hides the Gemini endpoint input when connected to an older core without model-provider-gemini', () => {
    connect(['model-providers', 'model-provider-models'])
    const html = renderToStaticMarkup(createElement(ProviderForm, { initial: draftOfPreset('custom'), onDone() {} }))
    expect(html).not.toContain('Gemini API 地址')
    expect(html).toContain('Cursor、Antigravity、Kimi Code')
    expect(html).toContain('用不了这个服务商的接口')
  })
})
