/** 真实 Agent 调用、会话、审批与画布绑定，DOC、CHN 和 PLY 用内存契约实现。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Approval from '@deepseek-ai/dsh-user-approval'
import * as kit from '@hua/agent-kit'
import * as canvas from '@hua/canvas-yjs'
import { chainDefinitions, ChainRegistry, createFakeChains, type ChainCompletion, type ChainRequest } from '@hua/chains'
import * as db from '@hua/db'
import { createFakeDocuments } from '@hua/documents'
import type { ProjectId } from '@hua/ids'
import { createFakePlaybooks } from '@hua/playbooks'
import * as policy from '@hua/policy'
import * as usage from '@hua/usage'
import { onTestFinished, vi } from 'vitest'
import * as tools from '../src/index.ts'

const position = { stageId: 'drafts', stepId: 'write', episode: 1 }
export const method = {
  name: '逐集写作', formatVersion: 1, language: 'zh-Hans', delivery: { stageId: 'drafts', stepId: 'write' },
  stages: [{
    id: 'drafts', title: '初稿', episodic: { batchSize: 1, resumeStep: 'write', continuity: 0 },
    steps: [{
      id: 'write', title: '剧本', instruction: 'PRIVATE-INSTRUCTION', scope: 'episode', context: [{ kind: 'source' }],
    }],
  }],
}
function unused(): never {
  throw new Error('unexpected chain target')
}

export async function host(projectId?: ProjectId, sessionBudget: 'unlimited' | number | { USD: number; CNY: number } = { USD: 5, CNY: 50 }) {
  const home = await mkdtemp(join(tmpdir(), 'hua-tool-playbooks-'))
  const ctx = new Context()
  vi.stubEnv('HUA_HOME', home)
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  })
  await mountAgentLoopTestDependencies(ctx)
  provideWorkingDirectoryFixture(ctx, home)
  await ctx.plugin(TokenMeter)
  await ctx.plugin(Approval)
  await ctx.plugin(db)
  await ctx.plugin(kit)
  await ctx.plugin(usage)
  await ctx.plugin(policy, { autonomy: 'ask_every_time', singleCallThreshold: 1, sessionBudget })
  await ctx.plugin(canvas)
  await mountAgentLoopTestHarness(ctx)
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('writing'), agentOptions: { provider: 'mock', model: 'recorded' },
    setup: async scoped => { await scoped.plugin(tools) },
  })
  const canvasId = ctx.canvas.create({ title: '工作台', ...(projectId && { projectId }) }).id
  const scope = projectId ? { kind: 'project', id: projectId } as const : { kind: 'canvas', id: canvasId } as const
  ctx.canvas.bindSession(canvasId, agent.session.id)
  const documents = createFakeDocuments()
  const price = { currency: 'CNY', amount: 2, metrics: { calls: 1 } }
  const execute = vi.fn(async (request: ChainRequest): Promise<ChainCompletion> => {
    if (request.chain !== 'screenplay') return unused()
    const { source } = request.intent
    return { status: 'succeeded', usage: price, diagnostics: [], candidate: {
      chain: 'screenplay', content: 'PRIVATE-DRAFT', basisRefs: source ? [source] : [],
    } }
  })
  const registry = new ChainRegistry(chainDefinitions.map(({ key }) => ({
    key, execute, protocols: { en: { system: key, output: 'out' }, 'zh-Hans': { system: key, output: '输出' } },
  })))
  const priceFor = vi.fn(() => price)
  const { chains, playbooks } = createFakeChains({
    registry, canAccess: () => true, quote: priceFor, approved: () => true,
    targets: {
      documents, storyAssets: { get: unused, manifest: unused, upsert: unused },
      styleProfiles: { read: unused, save: unused }, insertPlan: unused,
      generation: { spec: unused }, resolveBinding: unused,
    },
  })
  const service = createFakePlaybooks({
    documents, chains, playbookChains: playbooks,
    canAccess: target => {
      const access = tools.getPlaybookToolAccess()
      return !access || (target.kind === access.scope.kind && target.id === access.scope.id)
    },
    approved: quote => tools.getPlaybookToolAccess()?.approved(quote) === true,
    origin: () => tools.getPlaybookToolAccess()?.author ?? unused(),
  })
  ctx.provide('documents', documents)
  ctx.provide('playbooks', service)
  const doc = documents.create(scope, { kind: 'text', title: '原文', content: 'PRIVATE-SOURCE', author: 'person' })
  let seq = 0
  const invoke = (name: string, args: object) => executeModelToolFixture(ctx, {
    agent, name: name.endsWith('_task') ? name : 'playbook_' + name, arguments: args,
    callId: ToolCallId(`call-${++seq}`), signal: new AbortController().signal,
  })
  const create = async () => {
    await invoke('publish', method)
    const methodId = service.listMethods(scope).items[0]!.id
    const result = await invoke('create', {
      methodId, title: '海上', source: { documentId: doc.id, version: 1 },
    })
    const scriptId = service.list(scope).items[0]!.id
    const work = service.update({ scriptId, expectedRevision: 1 }, { kind: 'setEpisodeCount', count: 2, confirmed: false })
    return { result, methodId, scriptId, step: { scriptId, expectedRevision: work.revision, position } }
  }
  return { home, ctx, agent, service, scope, canvasId, invoke, create, price, priceFor, execute, documents, doc }
}
