import { describe, expect, it } from 'vitest'
import { formatQuoteText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { handoffRule, handoffSummary } from '../src/client/handoffReference.tsx'
import { en, formatMessage, zh } from '../src/client/locales.ts'

describe.each([zh, en])('交接引用 $handoffPrepare', locale => {
  const title = '雾港《灯塔》'
  const message = [
    formatMessage(locale.handoffWork, { title }),
    ...[1, 2].map(episode => formatMessage(locale.handoffDraft, {
      title: formatMessage(locale.episodeDefaultTitle, { episode }), version: 3, documentId: `draft-${String(episode)}`,
    })),
    formatMessage(locale.handoffReference, { id: 'script-1' }),
  ].join('\n')

  it('发送和回放只在完整引用范围内显示作品、集号、版本', () => {
    const quote = formatQuoteText(message)
    const text = `要求\n\n${quote}\n\n附言`
    const match = handoffRule.match(text, 0)
    expect(match?.data.title).toContain(title)
    expect(match?.data.body).toContain('v3')
    expect(match?.data.body).not.toMatch(/draft-|script-|documentId/u)
    expect(text.slice(match?.start, match?.end)).toBe(quote)
    expect(handoffRule.match(text, match?.end ?? 0)).toBeUndefined()
    expect(handoffSummary(message.replace('v3', 'v0'))).toBeUndefined()
    expect(handoffSummary(message.replace('draft-1', ''))).toBeUndefined()
    expect(handoffSummary(message + '\n附言')).toBeUndefined()
  })
})
