/** 链工具测试底座：装配真实 agent-kit、policy、approval、canvas-yjs 与内存 ctx.chains。 */
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Approval from '@deepseek-ai/dsh-user-approval'
import * as kit from '@hua/agent-kit'
import * as canvas from '@hua/canvas-yjs'
import * as chainHost from '@hua/chains'
import {
  chainDefinitions, ChainRegistry, createFakeChains,
  type AssetCandidateId, type ChainCompletion, type ChainExecutor, type ChainKey, type ChainModule, type ChainRequest, type ChainScope,
} from '@hua/chains'
import type {} from '@hua/connections'
import type { InsertPlanResult, ModelKey, PlanGraph, PlanNodeKey, ShotId } from '@hua/contracts'
import * as db from '@hua/db'
import { createFakeDocuments, type DocumentId } from '@hua/documents'
import type { CostEstimate } from '@hua/generation'
import { newMediaObjectId, newNodeId, type CanvasId, type MediaObjectId } from '@hua/ids'
import * as packs from '@hua/prompt-packs'
import * as policy from '@hua/policy'
import { createFakeStoryAssets } from '@hua/story-assets'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import * as usage from '@hua/usage'
import { onTestFinished, vi } from 'vitest'
import * as toolChains from '../src/index.ts'

export const route = { provider: 'mock', model: 'recorded' } as const

const protocols = {
  'zh-Hans': { system: 'system-zh', output: 'output-zh' },
  en: { system: 'system-en', output: 'output-en' },
} as const

export const ZERO_FINGERPRINT = '0'.repeat(64)

export function shotId(value: string): ShotId {
  return brandString<ShotId>(value)
}

export function planNodeKey(value: string): PlanNodeKey {
  return brandString<PlanNodeKey>(value)
}

export function assetCandidateId(value: string): AssetCandidateId {
  return brandString<AssetCandidateId>(value)
}

export function modelKey(value: string): ModelKey {
  return brandString<ModelKey>(value)
}

export interface ChainTestOptions {
  readonly sessionBudget?: { USD: number; CNY: number }
  readonly restore?: { database: string; documents: ReturnType<typeof createFakeDocuments> }
  readonly missingApproval?: boolean
  readonly local?: boolean | 'priced'
  readonly mountChains?: boolean
  readonly unavailable?: Partial<Record<ChainKey, 'HUA_CHAIN_MODEL_UNAVAILABLE' | 'HUA_CHAIN_PACK_INVALID'>>
  readonly quote?: (request: ChainRequest) => CostEstimate | undefined
  readonly executors?: Partial<Record<ChainKey, ChainExecutor>>
  readonly canAccess?: (scope: ChainScope, request?: ChainRequest) => boolean
  readonly insertPlan?: (canvasId: CanvasId, graph: PlanGraph) => InsertPlanResult
  readonly quotaSource?: () => 'byok' | 'cloud'
}

export function makePlanGraph(documentId: DocumentId, blockedShot?: string, shotCount = 2): PlanGraph {
  const items: PlanGraph['items'] = []
  for (let i = 1; i <= shotCount; i++) {
    const id = shotId(`s${String(i).padStart(2, '0')}`)
    const blocked = blockedShot === id
    items.push({
      identity: { kind: 'shot', documentId, shotId: id },
      inputFingerprint: ZERO_FINGERPRINT,
      nodes: blocked ? [] : [{
        nodeType: 'video_generation',
        key: planNodeKey(`${id}_video`),
        title: `镜头 ${id}`,
        model: modelKey('volcengine/seedance-2.0'),
        params: { durationSeconds: 5 },
        prompt: `镜头 ${id} 画面`,
        bindings: [],
      }],
      edges: [],
      report: {
        adjustments: i === 1 ? [{ code: 'duration_clamped', before: 7, after: 8 }] : [],
        blockedRefs: blocked ? [{ refKey: 'char_lin', expectedKind: 'image', reason: 'missing_primary_image' }] : [],
        issues: blocked ? [{ code: 'HUA_CHAIN_PLAN_BLOCKED', severity: 'error', message: '缺少主图' }] : [],
        durationSeconds: 5,
        mode: 'text_to_video',
      },
    })
  }
  return { items }
}

export function makeInsertResult(canvasId: CanvasId, graph: PlanGraph): InsertPlanResult {
  const orphanNodeId = newNodeId()
  return {
    canvasId,
    seq: 7,
    items: graph.items.map((item, index) => ({
      identity: item.identity,
      inputFingerprint: item.inputFingerprint,
      nodes: item.nodes.map(node => index === 0
        ? { key: node.key, nodeId: newNodeId(), action: 'created' as const }
        : {
          key: node.key,
          nodeId: newNodeId(),
          action: 'skipped' as const,
          skipReason: 'prompt_edited' as const,
          staleOutput: true,
        }),
    })),
    orphanNodeIds: [orphanNodeId],
  }
}

export async function createChainToolHost(options: ChainTestOptions = {}) {
  const home = await mkdtemp(join(tmpdir(), 'hua-tool-chains-'))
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
  if (options.local === 'priced') await ctx.plugin(Jsonl, { root: join(home, 'sessions'), compression: 'none' })
  await ctx.plugin(TokenMeter)
  if (!options.missingApproval) await ctx.plugin(Approval)
  if (options.restore) await copyFile(options.restore.database, join(home, 'hua.db'))
  await ctx.plugin(db)
  await ctx.plugin(kit)
  await ctx.plugin(usage)
  if (!options.missingApproval) {
    await ctx.plugin(policy, {
      autonomy: 'ask_every_time',
      singleCallThreshold: 1,
      sessionBudget: options.sessionBudget ?? { USD: 5, CNY: 50 },
    })
  }
  await ctx.plugin(canvas)
  const sourceFor = vi.fn(() => options.quotaSource?.() ?? 'byok')
  ctx.provide('connections', { sourceFor, selector: { candidates: () => [{}] } })

  const documents = options.restore?.documents ?? createFakeDocuments()
  const storyAssets = createFakeStoryAssets()
  const styleProfiles = createFakeStyleProfiles()
  const insertPlan = vi.fn((canvasId: CanvasId, graph: PlanGraph) =>
    options.insertPlan ? options.insertPlan(canvasId, graph) : makeInsertResult(canvasId, graph))

  const mediaIds: MediaObjectId[] = [newMediaObjectId(), newMediaObjectId()]
  const modules: ChainModule[] = chainDefinitions.map(({ key }) => ({
    key,
    protocols,
    ...(options.unavailable?.[key] ? { unavailableReason: options.unavailable[key] } : {}),
    execute: options.executors?.[key] ?? (async (request): Promise<ChainCompletion> => {
      const usageEstimate: CostEstimate = { currency: 'USD', amount: 0.12, metrics: { tokens: 100 } }
      switch (request.chain) {
        case 'screenplay':
          return {
            status: 'succeeded',
            usage: usageEstimate,
            diagnostics: [],
            candidate: { chain: 'screenplay', content: '# 第一场\n雨夜霓虹。', basisRefs: chainHost.screenplayBasisRefs(request.intent) },
          }
        case 'style':
          return {
            status: 'succeeded',
            usage: usageEstimate,
            diagnostics: [],
            candidate: {
              chain: 'style',
              profile: {
                summary: '赛博雨夜高对比电影质感',
                image: { prompt: 'neon rain cinematic' },
                video: { prompt: 'slow dolly rain reflection' },
                referenceNotes: ['保留冷青主色'],
              },
            },
          }
        case 'assets_extract':
          return {
            status: 'succeeded',
            usage: usageEstimate,
            diagnostics: [],
            candidate: {
              chain: 'assets_extract',
              items: [
                { itemId: assetCandidateId('cand-1'), evidence: '林雾撑伞', input: { type: 'character', name: '林雾', createOnly: true } },
                { itemId: assetCandidateId('cand-2'), evidence: '霓虹巷口', input: { type: 'scene', name: '霓虹巷口', createOnly: true } },
              ],
            },
          }
        case 'storyboard':
          return {
            status: 'succeeded',
            usage: usageEstimate,
            diagnostics: [],
            candidate: {
              chain: 'storyboard',
              content: 's01: 雨夜开场\ns02: 人物回眸',
              basisRefs: chainHost.storyboardBasisRefs(request.intent),
              shots: [
                { shotId: shotId('s01'), body: '雨夜霓虹街道全景', durationSeconds: 4 },
                { shotId: shotId('s02'), body: '林雾回眸特写', durationSeconds: 5, predecessor: shotId('s01') },
              ],
            },
          }
        case 'shots_compile':
          return {
            status: 'succeeded',
            usage: usageEstimate,
            diagnostics: [],
            candidate: {
              chain: 'shots_compile',
              graph: makePlanGraph(request.intent.storyboard.documentId),
            },
          }
        case 'review':
          return {
            status: 'succeeded',
            usage: usageEstimate,
            diagnostics: [],
            candidate: {
              chain: 'review',
              shots: request.intent.shotIds.map(id => ({
                shotId: id,
                evidence: `镜头 ${id} 对照依据`,
                deviations: [`${id} 光影偏暗`],
                suggestions: [`提高 ${id} 逆光强度`],
                unknowns: [],
              })),
            },
          }
        case 'watch':
          return {
            status: 'succeeded',
            usage: usageEstimate,
            diagnostics: [],
            candidate: {
              chain: 'watch',
              observations: request.intent.segments.map((segment, index) => ({
                ...segment,
                observation: `第 ${index + 1} 段雨夜画面清晰`,
                matches: ['雨夜氛围一致'],
                differences: index === 0 ? ['人物朝向偏左'] : [],
                unknowns: [],
              })),
            },
          }
      }
    }),
  }))

  const registry = new ChainRegistry(modules)
  const { chains, playbooks } = createFakeChains({
    registry,
    targets: {
      documents,
      storyAssets,
      styleProfiles,
      insertPlan,
      generation: {
        spec: (key: ModelKey) => ({
          key,
          kind: 'video' as const,
          displayName: '视频',
          apiFormats: [],
          capabilities: { outputKind: 'video' as const },
          pricing: { currency: 'USD' },
        }),
      },
      resolveBinding: () => undefined,
    },
    canAccess: options.canAccess ?? (() => true),
    quote: options.quote ?? (() => ({ currency: 'USD', amount: 0.25, metrics: { units: 1 } })),
    approved: () => true,
  })

  const startJob = vi.fn<Context['jobs']['start']>(spec => {
    const id = brandString<ReturnType<Context['jobs']['start']>>('job-paid')
    spec.run({ id, append() {}, updateProgress() {} })
    return id
  })
  if (options.local) {
    ctx.provide('documents', documents)
    ctx.provide('storyAssets', storyAssets)
    ctx.provide('styleProfiles', styleProfiles)
    ctx.provide('generation', {
      spec: (key: ModelKey) => ({
        key, kind: 'video', displayName: '视频', apiFormats: [],
        ui: { defaults: { durationSeconds: 5 }, fields: [{ key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', min: 4, max: 8 }] },
        capabilities: { outputKind: 'video' }, pricing: { currency: 'CNY' },
      }),
    })
    ctx.provide('jobs', { start: startJob })
    await ctx.plugin(packs)
    await ctx.plugin(chainHost, {
      routes: options.local === 'priced' ? [{
        ...route, price: { currency: 'CNY', input: 2, cacheRead: 1, cacheWrite: 2, output: 8 },
        limits: { maxRepairs: 1, maxInputTokens: 128000, maxTokens: 1000 }, messageOverheadTokens: 10,
      }] : [],
    })
  } else if (options.mountChains !== false) {
    ctx.provide('chains', chains)
    ctx.provide('chainSpend', {
      async run(request, owner) { return chains.run(request, owner, owner.session.id) },
      async prepareSpend(request, owner) {
        const estimate = chains.estimate(request, owner.session.id)
        const digest = JSON.stringify({ request, estimate })
        return {
          estimate, digest, source: sourceFor(), model: `${route.provider}/${route.model}`,
          dispatch(approvedDigest) {
            if (approvedDigest !== digest) throw new chainHost.ChainError('HUA_CHAIN_APPROVAL_REQUIRED')
            return chains.run(request, owner, owner.session.id)
          },
        }
      },
    } satisfies chainHost.ChainSpend)
  }
  await mountAgentLoopTestHarness(ctx)

  const openAgent = async (id: string) => {
    const { agent } = await ctx.agents.create({
      sessionId: SessionId(id),
      agentOptions: route,
      setup: async scoped => {
        await scoped.plugin(toolChains)
      },
    })
    return agent
  }

  let seq = 0
  const invoke = (agent: Awaited<ReturnType<typeof openAgent>>, name: string, args: unknown) =>
    executeModelToolFixture(ctx, {
      agent,
      name,
      arguments: args,
      callId: ToolCallId(`${options.restore ? 'restored-' : ''}${name}-${++seq}`),
      signal: new AbortController().signal,
    })

  return { ctx, home, chains, playbooks, documents, storyAssets, styleProfiles, insertPlan, sourceFor, mediaIds, openAgent, invoke, startJob }
}
