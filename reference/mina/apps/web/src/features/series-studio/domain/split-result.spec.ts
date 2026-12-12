import { expect, test } from 'bun:test'
import type { ScriptBatch } from '@mina/contracts/modules/series/script-batch'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { hasSplitResultMessage, readableSplitSummary, splitResultVersion } from './split-result'

const batch = (status: ScriptBatch['status'], version: number, confirmedDraftVersion?: number) => ({
  id: 'batch_2', status, document: { id: 'doc_2', version }, summary: { confirmedDraftVersion },
}) as ScriptBatch
const message = (version: number, batchId = 'batch_2') => ({
  role: 'assistant', parts: [{ type: 'document', landing: { kind: 'committed', batchId, toVersion: version } }],
}) as ChatMessage

test('confirming and later renumbering keep the original AI result identity', () => {
  for (const version of [3, 4, 7]) {
    const confirmed = batch('locked', version, 2)
    expect(splitResultVersion(confirmed)).toBe(2)
    expect(hasSplitResultMessage([message(1), message(2)], confirmed)).toBe(true)
  }
})

test('a new draft cannot be hidden by another batch or an older AI result', () => {
  const ready = batch('ready', 3, 2)
  expect(hasSplitResultMessage([message(2), message(3, 'batch_1')], ready)).toBe(false)
  expect(hasSplitResultMessage([message(3)], ready)).toBe(true)
})

test('legacy confirmed batches and missing chat history still get a recoverable card', () => {
  expect(hasSplitResultMessage([message(2)], batch('locked', 2))).toBe(true)
  expect(hasSplitResultMessage([], batch('locked', 3, 2))).toBe(false)
  expect(hasSplitResultMessage([message(3)], batch('locked', 3, 2))).toBe(false)
})

test('legacy summaries retain meaningful details without exposing boundary parameter names', () => {
  expect(readableSplitSummary('依照 `requiredEpisodeStartLines` 分为 12 集，保留两处同名章节。', '原稿中的分集标记'))
    .toBe('依照 原稿中的分集标记 分为 12 集，保留两处同名章节。')
})
