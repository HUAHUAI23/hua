import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ImageBlock } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { openTestDatabase } from '@hua/db'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  callLoggedChainModel, chainUserMessage, readChainInputSnapshots, type ChainInputSnapshot, type ChainModelRequest,
} from '../src/index.ts'

type AttachmentId = ImageBlock['attachment']['attachmentId']
const sessionId = SessionId('chain-replay')

async function fixture(storage?: ReturnType<typeof openTestDatabase>, restore = false) {
  const { database, path, cleanup } = storage ?? openTestDatabase()
  if (!storage) onTestFinished(cleanup)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(Jsonl, { root: join(dirname(path), 'sessions'), compression: 'none' })
  ctx.provide('huaDb', database)
  await mountAgentLoopTestHarness(ctx)
  const handle = restore
    ? await ctx.agents.createFromData(await ctx.sessionData.open(sessionId, { mode: 'write' }), {
        mode: 'restore', agentOptions: { provider: 'mock', model: 'mock' },
      })
    : await ctx.agents.create({ sessionId, agentOptions: { provider: 'mock', model: 'mock' } })
  return { ctx, session: handle.agent.session, close: () => handle.dispose() }
}

const input: ChainInputSnapshot = {
  chain: 'screenplay', runId: 'run-1' as ChainInputSnapshot['runId'], attempt: 1,
  locale: 'zh-Hans', packageVersion: '0.1.0',
  prompt: {
    protocols: { system: '系统', output: '输出' },
    modules: [{ key: 'voice', name: '语气', content: '克制', isEnabled: true, digest: 'digest', rev: 2, source: 'override' }],
  },
  context: { documents: [{ documentId: 'doc-1', version: 3, content: '渡口' }] },
  model: { provider: 'mock', model: 'mock', capabilities: { inputImages: 2 } },
  request: { provider: 'mock', model: 'mock', system: '完整协议', messages: [{ role: 'user', content: [{ type: 'text', text: '写作' }] }] },
}

it('labels ordered attachment blocks immediately before their replayable reference', () => {
  const message = chainUserMessage('检查附件', [
    { type: 'image', attachment: { attachmentId: brandString<AttachmentId>('sha256:first'), mediaType: 'image/png', bytes: 10, width: 1, height: 1 } },
    { type: 'image', attachment: { attachmentId: brandString<AttachmentId>('sha256:second'), mediaType: 'image/png', bytes: 20, width: 2, height: 2 } },
  ], 'zh-Hans')
  expect(message.content).toEqual([
    { type: 'text', text: '检查附件' },
    { type: 'text', text: '[附件 1｜upload_1]' },
    { type: 'image', attachment: { attachmentId: brandString<AttachmentId>('sha256:first'), mediaType: 'image/png', bytes: 10, width: 1, height: 1 } },
    { type: 'text', text: '[附件 2｜upload_2]' },
    { type: 'image', attachment: { attachmentId: brandString<AttachmentId>('sha256:second'), mediaType: 'image/png', bytes: 20, width: 2, height: 2 } },
  ])
})

it('flushes the frozen request before calling and restores it from JSONL', async () => {
  const storage = openTestDatabase()
  onTestFinished(storage.cleanup)
  const first = await fixture(storage)
  const context = { documents: [{ documentId: 'doc-1', version: 3, content: '渡口' }] }
  const mutable = { ...input, context }
  const call = vi.fn(async (request: ChainModelRequest) => request)
  const result = await callLoggedChainModel(first.session, first.ctx.sessions, mutable, new AbortController().signal, call)
  context.documents[0]!.content = '上游已改变'
  expect(result).toEqual(input.request)
  await first.close()
  const restored = await fixture(storage, true)
  expect(await readChainInputSnapshots(restored.session)).toEqual([input])
  await restored.close()
})

it('does not call the model when the Session flush has no persistence listener', async () => {
  const current = await fixture()
  const call = vi.fn()
  const flush = vi.spyOn(current.ctx.sessions, 'flush').mockResolvedValue(false)
  await expect(callLoggedChainModel(current.session, current.ctx.sessions, input, new AbortController().signal, call))
    .rejects.toMatchObject({ code: 'HUA_CHAIN_SESSION_LOG_FAILED' })
  expect(flush).toHaveBeenCalledOnce()
  expect(call).not.toHaveBeenCalled()
  await current.close()
})
