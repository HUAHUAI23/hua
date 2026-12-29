/** 独立的 DOC 和 PLY 数据库。仅模型和链调度使用离线实现。 */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { chainDefinitions, ChainRegistry, createFakeChains, type ChainCompletion, type ChainRequest } from '@hua/chains'
import { openTestDatabase } from '@hua/db'
import { createDocumentsService, DOCUMENT_MIGRATIONS, type DocumentScope } from '@hua/documents'
import { createPlaybookRunner, PLAYBOOK_MIGRATIONS, type MethodDefinition, type StageId, type StepId } from '@hua/playbooks'
import { onTestFinished, vi } from 'vitest'
import { getPlaybookToolAccess } from '../../../packages/agent/tool-playbooks/src/index.ts'
import { PLAYBOOK_SOURCE_OUTLINE } from '../routes/playbook.ts'

const outline = brandString<StageId>('outline')
const script = brandString<StageId>('script')
const beat = brandString<StepId>('beat')
const write = brandString<StepId>('write')
export const plan = (episode: number) => ({ stageId: outline, stepId: beat, episode })
export const draft = (episode: number) => ({ stageId: script, stepId: write, episode })
export const method: MethodDefinition = {
  name: '逐集承接', formatVersion: 1, language: 'zh-Hans', delivery: { stageId: script, stepId: write },
  stages: [{
    id: outline, title: '分集大纲', episodic: { batchSize: 1, resumeStep: beat, continuity: 0 },
    steps: [{ id: beat, title: '大纲', instruction: '提炼本集大纲', scope: 'episode', context: [{ kind: 'source' }] }],
  }, {
    id: script, title: '分集剧本', episodic: { batchSize: 1, resumeStep: write, continuity: 1, follows: outline },
    steps: [{ id: write, title: '剧本', instruction: '承接上一集写出本集', scope: 'episode',
      context: [{ kind: 'follows_delivery', stageId: outline }, { kind: 'continuity', count: 1 }] }],
  }],
}

function unused(): never { throw new Error('意外调用其他写入目标') }

export function studio(
  scope: DocumentScope,
  onCheckpoint = () => {},
  registerCleanup: (cleanup: () => Promise<void>) => void = onTestFinished,
) {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  registerCleanup(async () => {
    try { await ctx.fiber.dispose() } finally { cleanup() }
  })
  database.registerMigrations('documents', DOCUMENT_MIGRATIONS)
  database.registerMigrations('playbooks', PLAYBOOK_MIGRATIONS)
  for (const entityType of ['document', 'document_version', 'script_method', 'script', 'script_checkpoint']) {
    database.registerBackupTable({ table: entityType + 's', entityType })
  }
  ctx.provide('huaDb', database)
  const documents = createDocumentsService(ctx)
  const price = { currency: 'CNY', amount: 1, metrics: { calls: 1 } }
  const canAccess = (target: DocumentScope) => target.id === scope.id && target.kind === scope.kind
  let calls = 0
  const execute = vi.fn(async (request: ChainRequest): Promise<ChainCompletion> => {
    if (request.chain !== 'screenplay') return unused()
    const { source, continuity = [] } = request.intent
    const basisRefs = [...(source ? [source] : []), ...continuity]
    return { status: 'succeeded', usage: price, diagnostics: [],
      candidate: { chain: 'screenplay', content: '雾港密信 · 第' + ++calls + '稿', basisRefs } }
  })
  const registry = new ChainRegistry(chainDefinitions.map(({ key }) => ({
    key, execute, protocols: { en: { system: key, output: 'out' }, 'zh-Hans': { system: key, output: '输出' } },
  })))
  const { chains, playbooks } = createFakeChains({
    registry, canAccess, quote: () => price, approved: () => true,
    targets: {
      documents, storyAssets: { get: unused, manifest: unused, upsert: unused },
      styleProfiles: { read: unused, save: unused }, insertPlan: unused,
      generation: { spec: unused }, resolveBinding: unused,
    },
  })
  const runner = createPlaybookRunner({
    ctx, database, documents, canAccess, chains, onCheckpoint, playbookChains: playbooks,
    approved: quote => getPlaybookToolAccess()?.approved(quote) ?? true,
    origin: () => getPlaybookToolAccess()?.author ?? { author: 'person' },
  })
  function create(definition = method, count = 3) {
    const source = documents.create(scope, { title: '原文', content: PLAYBOOK_SOURCE_OUTLINE, kind: 'text', author: 'person' })
    const work = runner.create(scope, {
      title: '雨夜灯塔', methodId: runner.publish(scope, definition).id, source: { documentId: source.id, version: 1 },
    })
    return runner.update({ scriptId: work.id, expectedRevision: work.revision }, { kind: 'setEpisodeCount', count, confirmed: false })
  }
  return { database, runner, chains, documents, execute, create, playbooks }
}
