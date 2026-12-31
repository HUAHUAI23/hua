import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader, { EntryTree } from '@deepseek-ai/cordis-plugin-loader'
import Group from '@deepseek-ai/cordis-plugin-group'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentPreset from '@deepseek-ai/dsh-agent-preset'
import Registry from '@deepseek-ai/dsh-agent-preset-registry'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import Attachments from '@deepseek-ai/dsh-attachment-local'
import { JobId, type JobHooks, type JobSpec } from '@deepseek-ai/dsh-jobs'
import * as persona from '@deepseek-ai/dsh-persona'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as filesystem from '@deepseek-ai/dsh-skill-filesystem'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as toolSkill from '@deepseek-ai/dsh-tool-skill'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as todo from '@deepseek-ai/dsh-tool-todo'
import Approval from '@deepseek-ai/dsh-user-approval'
import * as kit from '@hua/agent-kit'
import * as wake from '@hua/agent-wake'
import * as canvas from '@hua/canvas-yjs'
import * as db from '@hua/db'
import * as documents from '@hua/documents'
import * as knowledge from '@hua/knowledge'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import * as facts from '@hua/facts'
import * as flows from '@hua/flows'
import * as generation from '@hua/generation'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { createFakeLocalTasks, type GenTasks } from '@hua/gen-tasks'
import { newGenTaskId } from '@hua/ids'
import * as media from '@hua/media-store'
import * as skills from '@hua/skills'
import * as assets from '@hua/story-assets'
import * as toolAssets from '@hua/tool-assets'
import * as toolCanvas from '@hua/tool-canvas'
import * as toolChains from '@hua/tool-chains'
import * as toolCompose from '@hua/tool-compose'
import * as toolDocuments from '@hua/tool-documents'
import * as toolFlows from '@hua/tool-flows'
import * as toolGenerate from '@hua/tool-generate'
import * as referenceHost from '@hua/tool-reference/host'
import * as toolReference from '@hua/tool-reference'
import * as toolMedia from '@hua/tool-media'
import * as toolPlaybooks from '@hua/tool-playbooks'
import * as usage from '@hua/usage'
import { binding } from '../../../generation/gen-tasks/tests/fixture.ts'
import * as policy from '../../policy/src/index.ts'
import { onTestFinished, vi } from 'vitest'
import * as mediaAccess from '../src/media-access.ts'
import * as preset from '../src/index.ts'

const modules = new Map<string, unknown>([
  ['@deepseek-ai/dsh-skill-filesystem', filesystem],
  ['cordis:group', Group], ['@hua/preset-general/media-access', mediaAccess],
  ['@deepseek-ai/dsh-agent-preset', AgentPreset], ['@deepseek-ai/dsh-persona', persona],
  ['@deepseek-ai/dsh-tool-todo', todo], ['@hua/preset-general', preset],
  ['@deepseek-ai/dsh-tool-skill', toolSkill], ['@hua/skills', skills],
  ['@hua/agent-kit', kit], ['@hua/facts', facts],
  ['@hua/agent-wake', wake], ['@hua/tool-assets', toolAssets], ['@hua/tool-canvas', toolCanvas],
  ['@hua/tool-compose', toolCompose],
  ['@hua/tool-reference', toolReference],
  ['@hua/tool-playbooks', toolPlaybooks],
  ['@hua/tool-chains', toolChains], ['@hua/tool-documents', toolDocuments], ['@hua/tool-flows', toolFlows], ['@hua/tool-generate', toolGenerate], ['@hua/tool-media', toolMedia],
])

function patch(path: string) {
  return loadOverlayPatches('hua', fileURLToPath(new URL('../../../../../' + path, import.meta.url)))
}

/** 让会话使用云端来源，并返回可在审批途中修改的报价条件。 */
export function useCloudQuotes(ctx: Context) {
  vi.spyOn(ctx.connections, 'resolveSource').mockReturnValue('cloud')
  const terms = { amount: 25, accountId: 'account-1', environment: 'https://api.example.test', priceVersion: '3', validMs: 60_000 }
  const quoter = vi.fn<generation.CloudQuoter>(async ({ metrics, spec }) => {
    const { amount, validMs, ...cloud } = terms
    return {
      currency: 'HUA_CREDIT', amount, metrics, ...(spec && { spec }), cloud: { ...cloud, expiresAt: Date.now() + validMs },
    }
  })
  ctx.generation.registerCloudQuoter(quoter)
  return { terms, quoter }
}

const entries = composeEntries([
  patch('packages/bundle/base/cordis.patch.yml'),
  patch('packages/bundle/web-app/cordis.patch.yml'),
  ...['standard', 'ptc', 'minimal', 'cordis'].map(id => patch(`packages/bundle/web-app/presets/${id}.patch.yml`)),
  patch('hua/bundle/hua-base/cordis.patch.yml'),
])
const general = entries.find(row => row.id === 'hua-preset-general')!
export const generalConfig = preset.Config(general.config as Parameters<typeof preset.Config>[0])
const policyEntry = entries.find(row => row.id === 'hua-policy')!
export const policyConfig = policyEntry.config as Parameters<typeof policy.Config>[0]
const standard = entries.find(row => row.id === 'preset-standard')!
export const standardConfig = AgentPreset.Config(standard.config as Parameters<typeof AgentPreset.Config>[0])
export const registry = entries.find(row => row.id === 'agent-preset-registry')!
export const registryConfig = registry.config as { default: string; aliases: Record<string, string> }
export const route = { provider: 'mock', model: 'recorded' }

type TaskConnections = Pick<Context['connections'], 'resolveSource' | 'preview' | 'select' | 'list'> & {
  selector: Pick<Context['connections']['selector'], 'candidates' | 'reportSuccess' | 'reportFailure' | 'release'>
}
type TaskConnection = ReturnType<TaskConnections['select']>

/** 预估和提交使用相同的连接，按配置顺序选择尚未尝试的线路。 */
export function taskConnections(routes: readonly [TaskConnection, ...TaskConnection[]]): TaskConnections {
  const candidates: TaskConnections['selector']['candidates'] = ({ kind, model, source, excludedConnectionIds }) =>
    routes.filter(route => route.enabled && route.kind === kind && route.source === source
      && route.models.includes(model) && !excludedConnectionIds?.includes(route.id))
  const select: TaskConnections['select'] = request => {
    const route = candidates(request).find(item => request.selectedServiceId === undefined
      || (item.serviceId ?? item.id) === request.selectedServiceId)
    if (!route) throw new generation.GenerationError('No matching connection', 'HUA_GEN_CONNECTION_MISSING')
    return route
  }
  return {
    resolveSource: () => routes[0].source, list: () => routes,
    select,
    preview(request) {
      const { id, serviceId, upstream, source } = select(request)
      return { serviceId: serviceId ?? id, connectionId: id, upstream, source }
    },
    selector: { candidates, reportSuccess: vi.fn(), reportFailure: vi.fn(), release: vi.fn() },
  }
}

export async function host({ missing, sessionBudget, filmServices, autoThreshold, mountTasks, localSkills, existingHome, standardOnly }: {
  standardOnly?: boolean
  localSkills?: boolean
  existingHome?: string
  mountTasks?: (ctx: Context, home: string) => Promise<void>
  filmServices?: boolean
  autoThreshold?: number
  missing?: 'approval' | 'policy' | 'storyAssets'
  sessionBudget?: { USD: number; CNY: number; HUA_CREDIT?: number }
} = {}) {
  const home = existingHome ?? await mkdtemp(join(tmpdir(), 'hua-pre-'))
  const ctx = new Context()
  vi.stubEnv('HUA_HOME', home)
  const imports = vi.spyOn(EntryTree.prototype, 'import').mockImplementation(async name => {
    if (!modules.has(name)) throw new Error('Unexpected preset module ' + name)
    return modules.get(name)
  })
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally {
      imports.mockRestore()
      vi.unstubAllEnvs()
      if (!existingHome) await rm(home, { recursive: true, force: true })
    }
  })
  ctx.baseUrl = import.meta.url
  await ctx.plugin(Loader)
  await mountAgentLoopTestDependencies(ctx)
  provideWorkingDirectoryFixture(ctx, home)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(TokenMeter)
  if (missing !== 'approval') await ctx.plugin(Approval)
  await ctx.plugin(Attachments, { dshHome: home })
  await ctx.plugin(db)
  await ctx.plugin(kit)
  await ctx.plugin(usage)
  if (missing !== 'approval' && missing !== 'policy') {
    await ctx.plugin(policy, {
      ...policyConfig,
      ...sessionBudget && { sessionBudget },
      ...autoThreshold !== undefined && { autonomy: 'auto_within_budget', singleCallThreshold: autoThreshold },
    })
  }
  await ctx.plugin(documents)
  await ctx.plugin(LocalFileSystem, { cwd: home })
  await ctx.plugin(knowledge)
  await ctx.plugin(canvas)
  await ctx.plugin(media)
  if (missing !== 'storyAssets') await ctx.plugin(assets)
  await ctx.plugin(generation)
  ctx.generation.models.register(openAIImageSpec)
  const create = vi.fn<GenTasks['create']>(input => {
    const task = ctx.generation.validate(input.draft)
    return {
      ...input, model: task.model, config: task.config, estimate: input.quote ?? ctx.generation.estimate(task),
      id: newGenTaskId(), status: 'queued', statusVersion: 1, attempt: 0, resources: [],
      createdAt: 1, updatedAt: 1, deadlineAt: 999,
    }
  })
  const attachJob = vi.fn(() => JobId('cat'))
  const jobs: JobHooks[] = []
  const start = vi.fn((spec: JobSpec) => {
    const id = JobId(`${spec.kind}-${jobs.length}`)
    jobs.push(spec.run({ id, append: vi.fn(), updateProgress: vi.fn() }))
    return id
  })
  ctx.provide('jobs', { start, list: () => [], events: { subscribe: vi.fn() } })
  if (mountTasks) {
    await mountTasks(ctx, home)
  } else {
    ctx.provide('connections', {
      resolveSource: () => 'byok',
      preview: ({ source }) => ({ serviceId: binding.id, connectionId: binding.id, upstream: binding.upstream, source }),
    } satisfies Pick<Context['connections'], 'resolveSource' | 'preview'>)
    ctx.provide('genTasks', {
      create, attachJob, list: () => [],
      get(id: string) {
        for (const row of create.mock.results) {
          if (row.type === 'return' && row.value.id === id) return row.value
        }
        return undefined
      },
      deliveryReceipts: () => ({ scan: () => ({ sessions: [], next: Infinity }) }),
    })
    ctx.provide('localTasks', createFakeLocalTasks({ database: ctx.huaDb, events: ctx, startJob: start }))
    ctx.provide('sessionController', { resolveAgent: vi.fn() })
  }
  await ctx.plugin(flows)
  await mountAgentLoopTestHarness(ctx)
  if (missing) {
    // 这些场景只检查其他依赖缺失时的 preset 绑定和花费门控。
    ctx.provide('referenceTools', { invoke: vi.fn() })
    ctx.provide('referenceVideo', { list: vi.fn() })
  } else {
    ctx.provide('ffmpeg', { resolve: vi.fn(), run: vi.fn(), probe: vi.fn() })
    await ctx.plugin(referenceHost)
  }
  if (filmServices) {
    ctx.provide('chains', { list: vi.fn() })
    ctx.provide('chainPreview', { compile: vi.fn() })
    ctx.provide('chainSpend', { prepareSpend: vi.fn(), run: vi.fn() })
    ctx.provide('composePlanner', { plan: vi.fn() })
    ctx.provide('compose', { validate: vi.fn(), create: vi.fn(), get: vi.fn(), list: vi.fn(), cancel: vi.fn() })
  }
  await ctx.plugin(Registry, registryConfig)
  // Exercise standard tools without starting shell or network services.
  const plugins = standardConfig.plugins.filter(row => row.id === 'tool-todo' || row.id === 'tool-skill' || row.id === 'persona')
  if (localSkills) {
    vi.stubEnv('DSH_HOME', join(home, 'dsh'))
    vi.stubEnv('DSH_AGENTS_HOME', join(home, '.agents-home'))
    plugins.push({ id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem', config: { watchStabilityThresholdMs: 20 } })
  }
  await ctx.loader.root.update(structuredClone([
    ...entries.filter(row => row.name === '@deepseek-ai/dsh-agent-preset' && row.id !== standard.id),
    { ...standard, disabled: !standardOnly, config: { id: 'standard', plugins } },
    ...standardOnly ? [] : [general],
  ]))
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  const open = async (id: string, presetId?: string) => (await ctx.agents.create({
    sessionId: SessionId(id), agentOptions: route,
    setup: async scoped => { await ctx.agentPresets.mount(scoped, presetId) },
  })).agent
  return { ctx, home, open, create, attachJob, jobs, start }
}
