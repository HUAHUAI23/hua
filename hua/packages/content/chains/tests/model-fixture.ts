/** 真实 Session 和本地提示词库上的初次调用、修复与冷启动。 */
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ImageBlock, LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { newChainRunId, prepareChainInput, type ChainInputServices, type ChainRequest } from '@hua/chains'
import { openTestDatabase } from '@hua/db'
import { createFakeDocuments } from '@hua/documents'
import { newProjectId } from '@hua/ids'
import { createPromptPacksService, PROMPT_PACK_MIGRATIONS } from '@hua/prompt-packs'
import { createFakeStoryAssets } from '@hua/story-assets'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import { onTestFinished, vi } from 'vitest'

const sessionId = SessionId('chain-replay')
const agentOptions = { provider: 'mock', model: 'mock' }
export const scope = { kind: 'project', id: newProjectId() } as const
export const base = { scope, locale: 'zh-Hans', idempotencyKey: 'private-key' } as const
export const target = { kind: 'create', title: '写入目标' } as const
export function fixture() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS)
  database.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' })
  database.registerBackupTable({ table: 'prompt_packages', entityType: 'prompt_package' })
  const documents = createFakeDocuments()
  const doc = documents.create(scope, { kind: 'storyboard', title: '稿', content: '前渡口后', author: 'person' })
  const storyboard = { documentId: doc.id, version: 1, range: { from: 1, to: 3 } }
  const execution = {
    runId: newChainRunId(), protocols: { system: '系统', output: '输出' }, signal: new AbortController().signal,
  }
  const model: LlmResolvedModelInfo = { provider: 'mock', id: 'mock', name: 'mock', inputModalities: ['image', 'text'] }
  const capabilities = { outputKind: 'video', maxInputImages: 2 } as const
  const spec = vi.fn<ChainInputServices['generation']['spec']>(key => ({
    key, kind: 'video', displayName: '视频', apiFormats: [], capabilities: { ...capabilities }, pricing: { currency: 'CNY' },
  }))
  const image: ImageBlock = {
    type: 'image', attachment: {
      attachmentId: brandString<ImageBlock['attachment']['attachmentId']>('sha256:' + 'a'.repeat(64)),
      mediaType: 'image/png', bytes: 10, width: 1, height: 1,
    },
  }
  const readMedia = vi.fn<ChainInputServices['readMedia']>(async () => [{ type: 'text', text: '首帧' }, image])
  const services = {
    documents, storyAssets: createFakeStoryAssets(), styleProfiles: createFakeStyleProfiles(),
    promptPacks: createPromptPacksService(database), generation: { spec }, readMedia,
    chains: { get: vi.fn<ChainInputServices['chains']['get']>(), outcome: vi.fn<ChainInputServices['chains']['outcome']>() },
  }
  async function open(restore = false) {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(Jsonl, { root: join(dirname(path), 'sessions'), compression: 'none' })
    await mountAgentLoopTestHarness(ctx)
    const handle = restore
      ? await ctx.agents.createFromData(await ctx.sessionData.open(sessionId, { mode: 'write' }), { mode: 'restore', agentOptions })
      : await ctx.agents.create({ sessionId, agentOptions })
    const { session } = handle.agent
    const prepare = (request: ChainRequest) => prepareChainInput(request, execution, services, session, model, { temperature: 0 })
    return { ctx, session, sessions: ctx.sessions, prepare, close: async () => {
      await handle.dispose()
      await ctx.fiber.dispose()
    } }
  }
  return { database, open, services, storyboard, model, execution, image }
}
