// @vitest-environment jsdom
import { fireEvent } from '@testing-library/react'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { newCanvasId } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import type {} from '../src/client/index.ts'
import { CanvasHome, type CanvasPanelInjected } from '../src/client/panel.tsx'
import { en, zh } from '../src/client/locales.ts'

it('retains the first draft on failure and releases the bound Session on return home', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sessionId = SessionId('canvas-test')
  await runtime.sessions.add({ id: sessionId })
  const send = vi.fn(async () => {})
  runtime.ctx.provide('conversation', { send })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas test locale')
  const id = newCanvasId()
  const ensure = vi.fn(async () => ({ sessionId })).mockRejectedValueOnce(new Error('Offline'))
  const actions: CanvasPanelInjected = {
    listCanvases: async () => ({ items: [{ id, title: 'Storyboard', createdAt: 0, updatedAt: 0 }] }),
    createCanvas: async () => ({ id }),
    ensureMainSession: ensure,
    retain: target => runtime.sessions.retain(target, { source: 'huaCanvas' }),
    openConversation: vi.fn(),
  }
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, ({ renderSlot }) =>
    renderSlot('main', {}, { entryKey: 'hua-canvas' }))
  runtime.slots.register({
    name: 'main', key: 'hua-canvas', locale: 'huaCanvas',
    children: { 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
    inject: (): { actions: CanvasPanelInjected } => ({ actions }),
  }, CanvasHome)
  runtime.slots.register({ name: 'hua.canvas.conversation' }, props => <span>{props.sessionId}</span>)
  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Storyboard'))
  expect(ensure).not.toHaveBeenCalled()
  const input = view.getByRole('textbox')
  fireEvent.change(input, { target: { value: 'Draw a cat' } })
  fireEvent.click(view.getByRole('button', { name: /Send|发送/ }))
  await view.findByRole('alert')
  expect(view.getByDisplayValue('Draw a cat')).toBe(input)
  fireEvent.click(view.getByRole('button', { name: /Retry|重试/ }))
  await view.findByText(sessionId)
  expect(send).toHaveBeenCalledWith('Draw a cat')
  fireEvent.click(view.getByRole('button', { name: /Your canvases|你的画布/ }))
  expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBe(0)
})
