import { brandString } from '@deepseek-ai/dsh-brand'
import type { CollectionId, KnowledgeHandoffId } from '@hua/knowledge/types'
import { completeHandoff, UnconfirmedReferences } from '../src/client/handoffLibraries.ts'
import { describe, expect, it, vi } from 'vitest'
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

  it('人物副本保留换行，摘要只显示人数，无法解析时显示原文', () => {
    const data = [{ name: '阿海', goal: '找回妹妹\n> 再回家' }]
    const payload = locale.handoffCast + JSON.stringify(data)
    const lines = message.split('\n')
    lines.splice(-1, 0, payload)
    const copy = lines.join('\n')
    const summary = handoffRule.match(formatQuoteText(copy), 0)?.data.body
    expect(summary).toContain(formatMessage(locale.handoffCastHint, { count: 1 }))
    expect(summary).not.toContain(data[0]!.name)
    expect(handoffSummary(copy.replace(payload, locale.handoffCast + '['))).toBeUndefined()
    expect(handoffSummary(copy.replace(payload, locale.handoffCast + '[]'))).toBeUndefined()
  })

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

it.each(['插入失败', '中止', '写入回执丢失'] as const)('交接%s时等待撤销，保留其他操作已添加的库', async mode => {
  const first = brandString<CollectionId>('one')
  const second = brandString<CollectionId>('two')
  const names = new Map([[first, '渡口'], [second, '灯塔']])
  const controller = new AbortController()
  const finish = vi.fn(() => { throw new Error('insertQuote') })
  const change = vi.fn(async (_id: KnowledgeHandoffId, _ids: readonly CollectionId[], action: 'add' | 'undo') => {
    if (action === 'add') {
      if (mode === '中止') controller.abort()
      if (mode === '写入回执丢失') throw new Error('offline')
    }
    return [first]
  })
  await expect(completeHandoff({ names, change }, controller.signal, finish)).rejects.toThrow()
  const id = change.mock.calls[0]![0]
  expect(change.mock.calls).toEqual([
    [id, [first, second], 'add'], [id, mode === '写入回执丢失' ? [first, second] : [first], 'undo'],
  ])
  expect(finish).toHaveBeenCalledTimes(mode === '插入失败' ? 1 : 0)
})

it('撤销请求失败时只列出本次写入的库', async () => {
  const first = brandString<CollectionId>('one')
  const second = brandString<CollectionId>('two')
  const names = new Map([[first, '渡口'], [second, '灯塔']])
  const change = vi.fn().mockResolvedValueOnce([second]).mockRejectedValueOnce(new Error('offline'))
  const result = completeHandoff({ names, change }, new AbortController().signal, () => { throw new Error('insertQuote') })
  await expect(result).rejects.toBeInstanceOf(UnconfirmedReferences)
  await expect(result).rejects.toMatchObject({ libraries: ['灯塔'] })
})
