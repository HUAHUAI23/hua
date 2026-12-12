import { afterAll, describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AgentLlmCall } from '@mina/contracts/modules/agent/llm-trace'
import { I18nProvider } from '../../../../app/i18n-provider'
import { TraceCallDetails } from './AgentRunTimeline'

const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
afterAll(() => {
  if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
  else Reflect.deleteProperty(globalThis, 'navigator')
})
const call: AgentLlmCall = { id: 'call', runId: 'run', threadId: 'thread', messageId: 'message',
  stepId: 'write', purpose: 'generate', attempt: 1, credentialSource: 'system', providerName: 'test',
  requestSystem: 'PRIVATE SYSTEM', requestMessages: [{ role: 'user', parts: [{ type: 'text', text: 'PRIVATE REQUEST' }] }],
  responseText: 'Saved manuscript', durationMs: 100, inputTokens: 10, outputTokens: 20,
  startedAt: '2026-10-01T00:00:00Z', finishedAt: '2026-10-01T00:00:01Z' }

describe('call request availability', () => {
  for (const [locale, title] of [
    ['en', 'Diagnostic details have expired'], ['zh-Hans', '诊断详情已过期'],
  ] as const) test(`${locale}: diagnostic availability keeps request, error, output and usage visible`, () => {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: locale, languages: [locale] } })
    const html = renderToStaticMarkup(<I18nProvider><TraceCallDetails call={{ ...call,
      diagnosticDetailsExpiredAt: '2026-10-16T00:00:00Z', errorCode: 'AI_PROVIDER_QUOTA_EXHAUSTED',
    }} /></I18nProvider>)
    expect(html).toContain(title)
    expect(html).toContain('PRIVATE SYSTEM')
    expect(html).toContain('PRIVATE REQUEST')
    expect(html).toContain('AI_PROVIDER_QUOTA_EXHAUSTED')
    expect(html).toContain('Saved manuscript')
    expect(html).toContain('10')
    expect(html).toContain('20')
  })
  for (const [locale, title, hint, systemTitle] of [
    ['en', 'Request details have expired', 'Saved results and usage are still available', 'System prompt'],
    ['zh-Hans', '请求详情已过期', '已保存的结果和用量仍然可用', '系统提示词'],
  ] as const) test(`${locale}: expiry hides stale request content and preserves business results and usage`, () => {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: locale, languages: [locale] } })
    const render = (value: AgentLlmCall) => renderToStaticMarkup(<I18nProvider><TraceCallDetails call={value} /></I18nProvider>)
    const retained = render(call)
    expect(retained).toContain('PRIVATE SYSTEM')
    expect(retained).not.toContain(title)
    const expired = render({ ...call, requestDetailsExpiredAt: '2026-10-16T00:00:00Z' })
    expect(expired).toContain(title)
    expect(expired).toContain(hint)
    expect(expired).toContain('role="status"')
    expect(expired).not.toContain('PRIVATE SYSTEM')
    expect(expired).not.toContain('PRIVATE REQUEST')
    expect(expired).not.toContain(systemTitle)
    expect(expired).toContain('Saved manuscript')
    expect(expired).toContain('100')
    expect(expired).toContain('10')
    expect(expired).toContain('20')
  })
})
