import { estimateTokens } from './domain/tokens'
import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import { AgentSessionResponseSchema, CreateAgentSessionSchema, UpdateAgentSessionSchema } from '@mina/contracts/modules/agent-kernel'
import { Hono } from 'hono'

import { HttpError } from '../../lib/http/http-error'
import { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import { FakeAccountsRepository } from '../../test/doubles/accounts/fake-accounts.repository'
import { FakeAgentKernelRepository } from '../../test/doubles/agent-kernel/fake-agent-kernel.repository'
import { createAgentKernel } from './agent-kernel'
import { createAgentKernelRoutes } from './kernel.routes'
import { decideCall, reviewsCheckpoint } from './domain/policy'
import { deriveSessionStatus } from './domain/session-status'
import { danglingCalls, renderTranscript, type SessionItem } from './domain/transcript'
import { turnHasNewEvidence } from './domain/progress'
import { ToolRejectedError, type AgentTool, type CapabilityPack, type PackFacts } from './public/capability'
import { resolveAgent, type AgentManifest } from './public/manifest'
import type { SessionAddress, TranscriptCard, TurnEntry } from './public/ports'
import { recordObjectiveMetrics, type KernelLimits } from './services/kernel-deps'

/** A pack with one draft tool, one paid background tool and one read tool, over an in-memory workspace. */
const createPack = () => {
  const state = { script: 0, clips: 0, readText: '', personWords: undefined as string | undefined, executed: [] as string[], cancelled: [] as string[], estimate: 40, reject: undefined as string | undefined, scriptFails: false,
    /** A target's retry, when the pack sends it once more after a passing fault. */
    retries: new Map<string, string>(), probed: new Map<string, 'pending' | 'succeeded' | 'failed' | 'cancelled'>() }
  const tools: AgentTool[] = [
    {
      name: 'write_script', kind: 'instant', sideEffect: 'draft', requires: [], produces: ['script'], checkpoint: 'script',
      description: () => 'Writes the script.', parameters: z.object({ request: z.string(), instruction: z.string().optional(), basis: z.string().optional() }),
      execute: async context => {
        await context.workspace()
        if (state.scriptFails) throw new Error('settings could not be saved')
        state.personWords = await context.personWords?.()
        state.script += 1
        state.executed.push(`write_script:${context.callId}`)
        return { status: 'ok', summary: `Script v${state.script} written.`, artifacts: [{ pack: 'demo', kind: 'script', version: state.script, label: 'Script' }] }
      },
    },
    {
      name: 'generate_clips', kind: 'job', execution: { kind: 'external', version: 1, plan: 'none', query: 'none', cancellable: true, targets: [] }, sideEffect: 'spend', requires: ['script'], produces: ['clips'],
      description: () => 'Generates the clips.', parameters: z.object({ count: z.number().int().positive(), basis: z.string().optional() }),
      describe: args => ({ title: `Generate ${args.count} clips` }),
      estimate: async (_context, args) => ({ credits: state.estimate * args.count }),
      execute: async (context, args) => {
        if (state.reject) throw new ToolRejectedError(state.reject)
        state.executed.push(`generate_clips:${context.idempotencyKey}`)
        return { status: 'started', summary: `${args.count} clips queued.`,
          job: { title: `Clips ×${args.count}`, targets: Array.from({ length: args.count }, (_unused, index) => ({ kind: 'clip', refId: `${context.callId}:${index}` })) } }
      },
      complete: async (_context, _args, outcome) => {
        const ok = outcome.targets.filter(target => target.status === 'succeeded').length
        state.clips += ok
        return { status: ok === outcome.targets.length ? 'succeeded' : ok ? 'partial' : 'failed', summary: `${ok}/${outcome.targets.length} clips ready.`, data: { ready: ok } }
      },
      cancel: async (_context, _args, targets) => { state.cancelled.push(...targets.map(target => target.refId)) },
    },
    {
      // Builds on the clips when they exist: the causal check keeps it from reading clips mid-render.
      name: 'grade_clips', kind: 'job', execution: { kind: 'external', version: 1, plan: 'none', query: 'none', cancellable: false, targets: [] }, sideEffect: 'draft', requires: [], reads: ['clips'], produces: ['grade'],
      description: () => 'Grades the clips.', parameters: z.object({ count: z.number().int().positive() }),
      execute: async context => ({ status: 'started', summary: 'Grading.', job: { title: 'Grade', targets: [{ kind: 'clip', refId: `${context.callId}:grade` }] } }),
      complete: async (_context, _args, outcome) => outcome.targets.every(target => target.status === 'succeeded')
        ? { status: 'succeeded', summary: `Graded by ${outcome.targets.map(target => target.refId).join(', ')}.` }
        : { status: 'failed', summary: 'Grading failed.' },
      cancel: async (_context, _args, targets) => { state.cancelled.push(...targets.map(target => target.refId)) },
    },
    {
      // A second half that starts from the first's result: the job goes on with new targets.
      name: 'plan_and_render', kind: 'job', execution: { kind: 'external', version: 1, plan: 'none', query: 'none', cancellable: false, targets: [] }, sideEffect: 'draft', requires: [], produces: ['render'],
      description: () => 'Plans, then renders.', parameters: z.object({}),
      execute: async context => ({ status: 'started', summary: 'Planning.', job: { title: 'Plan and render', targets: [{ kind: 'clip', refId: `${context.callId}:plan` }] } }),
      complete: async (context, _args, outcome) => outcome.targets.some(target => target.refId.endsWith(':render'))
        ? { status: 'succeeded', summary: `Rendered after ${outcome.targets.length} steps.` }
        : { status: 'succeeded', summary: 'Planned.', continueWith: { targets: [{ kind: 'clip', refId: `${context.callId}:render` }] } },
    },
    {
      // Background work whose result the person reviews.
      name: 'cut_draft', kind: 'job', execution: { kind: 'external', version: 1, plan: 'none', query: 'none', cancellable: false, targets: [] }, sideEffect: 'draft', requires: [], produces: ['cut'], checkpoint: 'cut', keyCheckpoint: true,
      description: () => 'Cuts a draft.', parameters: z.object({}),
      execute: async context => ({ status: 'started', summary: 'Cutting.', job: { title: 'Cut', targets: [{ kind: 'clip', refId: `${context.callId}:cut` }] } }),
      complete: async () => ({ status: 'succeeded', summary: 'Draft cut ready.' }),
    },
    {
      name: 'read_demo', kind: 'instant', sideEffect: 'read', requires: [], produces: [],
      description: () => 'Reads the workspace.', parameters: z.object({}),
      execute: async () => ({ status: 'ok', summary: 'Read.', data: { script: state.script, clips: state.clips, ...(state.readText ? { text: state.readText } : {}) } }),
      reconcile: async () => ({ status: 'succeeded', receipt: { provider: 'demo', state: 'already_done' }, result: { status: 'ok', summary: 'Read call reconciled.' } }),
    },
  ]
  const pack: CapabilityPack = {
    key: 'demo', tools, domainNote: () => '## Demo\nscript → clips.',
    workspace: { provision: async (session, setup) => ({ id: `ws_${session.sessionId}`, ...(setup !== undefined ? { setup } : {}) }), dispose: async () => undefined },
    facts: { read: async (): Promise<PackFacts> => ({
      text: `script: ${state.script ? `v${state.script}` : 'missing'}; clips: ${state.clips}`,
      fingerprint: JSON.stringify({ script: state.script, clips: state.clips }),
      artifacts: [{ kind: 'script', exists: state.script > 0 }, { kind: 'clips', exists: state.clips > 0, count: String(state.clips) }],
      describeChange: previous => `changed from ${previous}`,
    }) },
    verifyCompletion: async () => {
      const version = state.script
      return { valid: true, actual: { pack: 'demo', kind: 'script', id: 'doc_script_1', version }, validate: async () => version === state.script }
    },
    artifactKind: async (_reference, _session, id) => id === 'doc_script_1' ? 'script' : undefined,
    artifacts: [{ kind: 'script', titleMessageKey: 'demo_script', panel: 'demo.script' }, { kind: 'clips', titleMessageKey: 'demo_clips', panel: 'demo.clips' }],
    probes: { clip: async refId => state.probed.get(refId) ?? 'pending' },
    successors: { clip: async refId => state.retries.get(refId) },
  }
  return { pack, state }
}

const manifest: AgentManifest = {
  key: 'demo', version: 3, titleMessageKey: 't', descriptionMessageKey: 'd', highlights: [], starters: [], packs: ['demo'],
  identity: () => 'You make demo videos.', defaults: { autonomy: 'checkpoint' },
  guides: [{ key: 'ads', summary: () => 'Ad structure.', content: () => 'An ad opens with the hook.' }],
}

const createHarness = (defer: (work: () => Promise<void>) => void = work => { void work() }, limits: Partial<KernelLimits> = {},
  modelBudget?: NonNullable<Parameters<typeof createAgentKernel>[0]['modelBudget']>) => {
  const repository = new FakeAgentKernelRepository()
  const { pack, state } = createPack()
  const agent = resolveAgent(manifest, [pack])
  const queued: Array<{ kind: 'user' | 'notice'; clientMessageId?: string; cards?: TranscriptCard[]; messageId: string }> = []
  const runSnapshots = new Map<string, { runId: string; messageId: string; status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'; errorCode?: string }>()
  const posts: Array<{ cards: TranscriptCard[]; clientMessageId: string }> = []
  const cancelled: string[] = []
  const chosenModels: Array<string | null> = []
  const turnModels: Array<string | undefined> = []
  let counter = 0
  const kernel = createAgentKernel({
    repository, catalog: { list: () => [agent], get: key => key === 'demo' ? agent : undefined },
    runner: {
      createConversation: async () => ({ threadId: `thread_${counter += 1}` }),
      userTurn: async (_session, input) => { turnModels.push(input.model); const messageId = `msg_${counter += 1}`; queued.push({ kind: 'user', messageId, ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}) }); return { messageId } },
      noticeTurn: async (_session, input) => {
        if (!queued.some(entry => entry.clientMessageId === input.clientMessageId)) queued.push({ kind: 'notice', messageId: `msg_${counter += 1}`, clientMessageId: input.clientMessageId, cards: input.cards })
        const entry = queued.find(item => item.clientMessageId === input.clientMessageId)!
        // The unit harness has no chat scheduler to open this run. Keep the placeholder shape so
        // manually driven segments can stand in for the eventual authoritative opening.
        const snapshot = { runId: `pending:${input.clientMessageId}`, messageId: entry.messageId, status: 'queued' as const }
        runSnapshots.set(input.clientMessageId, snapshot)
        runSnapshots.set(snapshot.runId, snapshot)
        return snapshot
      },
      inspectRun: async (_session, input) => input.clientMessageId ? runSnapshots.get(input.clientMessageId) : input.runId ? runSnapshots.get(input.runId) : undefined,
      rename: async () => undefined,
      chooseModel: async (_session, model) => { if (model === 'not-offered') throw new Error('MODEL_NOT_SELECTABLE'); chosenModels.push(model) },
      cancel: async (_session: SessionAddress, messageId: string) => { cancelled.push(messageId) },
      purge: async () => undefined,
    },
    transcript: { post: async (_session, input) => { posts.push(input) }, signal: () => undefined },
    materials: { read: async (_session, input) => input.handle === 'm1:0' ? { text: 'abcdef'.slice(input.offset, input.offset + input.limit), totalCharacters: 6 } : undefined },
    // Tests can emulate process exit by retaining or dropping post-commit work.
    defer,
    ...(modelBudget ? { modelBudget } : {}),
    limits: () => limits,
  })
  let run = 0
  /** Plays one reasoning segment the way the chain does: open, feed scripted model steps, settle. */
  const segment = async (threadId: string, steps: Array<{ text?: string; calls?: Array<{ name: string; args?: unknown }>; problem?: string; repaired?: boolean; native?: boolean; completion?: 'completed' | 'declined' }>, trigger?: { text: string; messageId: string }) => {
    const runId = `run_${run += 1}`
    const turn = await kernel.turns.open({ threadId, runId, assistantMessageId: `assistant_${runId}`, locale: 'en',
      ...(trigger ? { trigger: { messageId: trigger.messageId, role: 'user' as const, text: trigger.text, attachments: [] } } : {}) })
    if (!turn) throw new Error('no turn')
    const advances = []
    let entries: TurnEntry[] = []
    for (const step of steps) {
      entries = await turn.entries()
      const advance = await turn.advance({ text: step.text ?? '', calls: (step.calls ?? []).map(call => ({ name: call.name, args: call.args ?? {} })),
        ...(step.problem ? { problem: step.problem } : {}), ...(step.repaired ? { repaired: true } : {}), ...(step.native ? { native: true } : {}),
        ...(step.completion ? { completion: step.completion } : {}) })
      advances.push(advance)
      if (!advance.continue) break
    }
    await kernel.turns.settle({ threadId, runId, status: 'succeeded' })
    await new Promise(resolve => setTimeout(resolve, 0))
    return { turn, advances, entries }
  }
  const start = async (options: { autonomy?: 'auto' | 'checkpoint' | 'step'; budgetCredits?: number; mode?: 'conversation' | 'task' } = {}) => {
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
      agentKey: 'demo', ...(options.mode === 'task' ? { workGoal: 'make an ad' } : {}),
      message: { parts: [{ type: 'text', text: 'make an ad' }] }, ...options,
    }, 'en')
    return { session: created.session, threadId: created.session.threadId, firstMessageId: created.messageId! }
  }
  const stateText = (entries: TurnEntry[]): string => { const last = entries.at(-1); return last?.role === 'context' ? last.text : '' }
  return { kernel, repository, pack, state, queued, runSnapshots, posts, cancelled, chosenModels, turnModels, segment, start, stateText }
}

describe('autonomy policy', () => {
  const budget = { spent: 0, reserved: 0 }
  test('reads and drafts never ask', () => {
    for (const autonomy of ['auto', 'checkpoint', 'step'] as const) {
      expect(decideCall({ autonomy, sideEffect: 'read', granted: false, budget, estimate: 0 })).toEqual({ action: 'run' })
      expect(decideCall({ autonomy, sideEffect: 'draft', granted: false, budget, estimate: 0 })).toEqual({ action: 'run' })
    }
  })
  test('spending follows autonomy or a standing grant, with an optional ceiling', () => {
    expect(decideCall({ autonomy: 'checkpoint', sideEffect: 'spend', granted: false, budget, estimate: 10 })).toEqual({ action: 'approve' })
    expect(decideCall({ autonomy: 'checkpoint', sideEffect: 'spend', granted: true, budget: { ...budget, limit: 100 }, estimate: 10 })).toEqual({ action: 'run' })
    expect(decideCall({ autonomy: 'checkpoint', sideEffect: 'spend', granted: true, budget, estimate: 10 })).toEqual({ action: 'run' })
    expect(decideCall({ autonomy: 'auto', sideEffect: 'spend', granted: false, budget: { ...budget, limit: 100 }, estimate: 10 })).toEqual({ action: 'run' })
    expect(decideCall({ autonomy: 'auto', sideEffect: 'spend', granted: false, budget, estimate: 10 })).toEqual({ action: 'run' })
  })
  test('past the budget every mode asks, counting what running work reserved', () => {
    expect(decideCall({ autonomy: 'auto', sideEffect: 'spend', granted: true, budget: { limit: 100, spent: 50, reserved: 30 }, estimate: 40 }))
      .toEqual({ action: 'approve', overBudgetBy: 20 })
  })
  test('usage-only work does not require a platform budget increase after earlier calls overspent it', () => {
    const budget = { limit: 10, spent: 12, reserved: 3 }
    expect(decideCall({ autonomy: 'auto', sideEffect: 'spend', granted: false, budget, estimate: 0 })).toEqual({ action: 'run' })
    expect(decideCall({ autonomy: 'checkpoint', sideEffect: 'spend', granted: true, budget, estimate: 0 })).toEqual({ action: 'run' })
    expect(decideCall({ autonomy: 'checkpoint', sideEffect: 'spend', granted: false, budget, estimate: 0 })).toEqual({ action: 'approve' })
  })
  test('step-by-step sessions review every draft; key-point sessions review the pack\'s key decisions; automatic ones none', () => {
    expect(reviewsCheckpoint('step', 'script')).toBe(true)
    expect(reviewsCheckpoint('checkpoint', 'script')).toBe(false)
    expect(reviewsCheckpoint('checkpoint', 'script', true)).toBe(true)
    expect(reviewsCheckpoint('checkpoint', 'assets', false)).toBe(false)
    expect(reviewsCheckpoint('auto', 'script', true)).toBe(false)
    expect(reviewsCheckpoint('step', undefined)).toBe(false)
  })
})

describe('session status', () => {
  test('a decision outranks background work, and a running segment outranks both', () => {
    const base = { running: false, paused: false, openGates: 0, activeJobs: 0, lastRunFailed: false }
    expect(deriveSessionStatus(base)).toBe('idle')
    expect(deriveSessionStatus({ ...base, activeJobs: 2 })).toBe('waiting_jobs')
    expect(deriveSessionStatus({ ...base, activeJobs: 2, openGates: 1 })).toBe('waiting_user')
    expect(deriveSessionStatus({ ...base, activeJobs: 2, openGates: 1, running: true })).toBe('running')
    expect(deriveSessionStatus({ ...base, lastRunFailed: true })).toBe('failed')
    expect(deriveSessionStatus({ ...base, paused: true, activeJobs: 1 })).toBe('paused')
  })
})

describe('transcript', () => {
  const item = (seq: number, kind: SessionItem['kind'], payload: Record<string, unknown>, tokenEstimate = 10): SessionItem => ({ seq, kind, payload, tokenEstimate })
  test('keeps a tool batch intact and retains the newest user request in a tight window', () => {
    const items = [
      item(1, 'user', { text: 'first ask' }, 100),
      item(2, 'assistant', { text: 'Prior reasoning. '.repeat(200), calls: [{ id: 'c1', name: 'a', args: {} }, { id: 'c2', name: 'b', args: {} }] }, 400),
      item(3, 'tool_result', { callId: 'c1', name: 'a', status: 'ok', summary: 'one', data: { big: 'x' } }, 400),
      item(4, 'tool_result', { callId: 'c2', name: 'b', status: 'ok', summary: 'two' }, 400),
      item(5, 'user', { text: 'second ask' }, 100),
      item(6, 'assistant', { text: 'done', calls: [] }, 100),
    ]
    const full = renderTranscript(items)
    expect(full.entries.map(entry => entry.role)).toEqual(['user', 'assistant', 'tool', 'user', 'assistant'])
    const tool = full.entries[2]
    expect(tool?.role === 'tool' && tool.results.map(result => result.id)).toEqual(['c1', 'c2'])
    const tight = renderTranscript(items, { budget: 400 })
    expect(tight.omitted).toBe(4)
    expect(tight.entries.filter(entry => entry.role === 'user').map(entry => entry.role === 'user' ? entry.text : '')).toEqual(['second ask'])
    expect(tight.entries.some(entry => entry.role === 'tool')).toBe(false)
  })
  test('finds calls a dead segment left unanswered', () => {
    const items = [
      item(1, 'assistant', { text: '', calls: [{ id: 'c1', name: 'a', args: {} }, { id: 'c2', name: 'b', args: {} }] }),
      item(2, 'tool_result', { callId: 'c1', name: 'a', status: 'ok', summary: '' }),
    ]
    expect(danglingCalls(items).map(call => call.id)).toEqual(['c2'])
  })
})

describe('task progress evidence', () => {
  const item = (seq: number, kind: SessionItem['kind'], runId: string, payload: Record<string, unknown>): SessionItem => ({ seq, kind, runId, payload, tokenEstimate: 10 })

  test('a repeated successful read is not new progress, but changed facts are', () => {
    const items: SessionItem[] = [
      item(1, 'assistant', 'run-1', { text: '', calls: [{ id: 'call-1', name: 'read_demo', args: {} }] }),
      item(2, 'tool_result', 'run-1', { callId: 'call-1', name: 'read_demo', status: 'ok', summary: 'Read.', data: { script: 1 } }),
      item(3, 'assistant', 'run-2', { text: '', calls: [{ id: 'call-2', name: 'read_demo', args: {} }] }),
      item(4, 'tool_result', 'run-2', { callId: 'call-2', name: 'read_demo', status: 'ok', summary: 'Read.', data: { script: 1 } }),
    ]
    expect(turnHasNewEvidence(items, 'run-2')).toBe(false)
    items[3] = item(4, 'tool_result', 'run-2', { callId: 'call-2', name: 'read_demo', status: 'ok', summary: 'Read.', data: { script: 2 } })
    expect(turnHasNewEvidence(items, 'run-2')).toBe(true)
  })

  test('rewriting the plan or the brief is never progress on its own', () => {
    const items: SessionItem[] = [
      item(1, 'assistant', 'run-1', { text: '', calls: [{ id: 'call-1', name: 'update_plan', args: { items: [{ id: 'a', title: 'Render', status: 'active' }] } }] }),
      item(2, 'tool_result', 'run-1', { callId: 'call-1', name: 'update_plan', status: 'ok', summary: 'Plan recorded: 0/1 done.' }),
      item(3, 'assistant', 'run-2', { text: 'Submitted.', calls: [{ id: 'call-2', name: 'update_plan', args: { items: [{ id: 'a', title: 'Render', status: 'done' }] } }] }),
      item(4, 'tool_result', 'run-2', { callId: 'call-2', name: 'update_plan', status: 'ok', summary: 'Plan recorded: 1/1 done.' }),
    ]
    expect(turnHasNewEvidence(items, 'run-2')).toBe(false)
  })

  test('text alone is never progress, even after the person spoke; a workspace that moved is', () => {
    const items: SessionItem[] = [
      { seq: 1, kind: 'user', payload: { text: 'Finish the clip' }, tokenEstimate: 5 },
      item(2, 'assistant', 'run-2', { text: 'I will continue.', calls: [] }),
    ]
    expect(turnHasNewEvidence(items, 'run-2')).toBe(false)
    const quiet: SessionItem[] = [item(1, 'assistant', 'run-1', { text: 'Working.', calls: [] }), item(2, 'assistant', 'run-2', { text: 'Still working.', calls: [] })]
    expect(turnHasNewEvidence(quiet, 'run-2')).toBe(false)
    expect(turnHasNewEvidence(quiet, 'run-2', { factsChanged: true })).toBe(true)
  })

  test('B05: progress follows business inputs, stable failures, versions and revised goals', () => {
    const observation = (run: string, code: string, version: number, revision: number) => [
      item(1, 'assistant', run, { text: '', offer: { objectiveId: 'o', objectiveRevision: revision },
        calls: [{ id: run, name: 'write_script', args: { request: 'x', basis: run } }] }),
      item(2, 'tool_result', run, { callId: run, name: 'write_script', status: 'error', code, summary: run, data: { version, timestamp: run } }),
    ]
    const old = observation('a', 'busy', 1, 1)
    expect(turnHasNewEvidence([...old, ...observation('b', 'busy', 1, 1)], 'b')).toBe(false)
    for (const current of [observation('b', 'paused', 1, 1), observation('b', 'busy', 2, 1), observation('b', 'busy', 1, 2)]) {
      expect(turnHasNewEvidence([...old, ...current], 'b')).toBe(true)
    }
  })

  test('a new concrete tool failure is evidence, but repeating the same failure is not', () => {
    const items: SessionItem[] = [
      item(1, 'assistant', 'run-1', { text: '', calls: [{ id: 'call-1', name: 'write_script', args: { request: 'x' } }] }),
      item(2, 'tool_result', 'run-1', { callId: 'call-1', name: 'write_script', status: 'error', summary: 'The source is missing.' }),
      item(3, 'assistant', 'run-2', { text: '', calls: [{ id: 'call-2', name: 'write_script', args: { request: 'x' } }] }),
      item(4, 'tool_result', 'run-2', { callId: 'call-2', name: 'write_script', status: 'error', summary: 'The source is missing.' }),
    ]
    expect(turnHasNewEvidence(items, 'run-2')).toBe(false)
    items[3] = item(4, 'tool_result', 'run-2', { callId: 'call-2', name: 'write_script', status: 'error', summary: 'The source is unreadable.' })
    expect(turnHasNewEvidence(items, 'run-2')).toBe(true)
  })
})

describe('agent kernel', () => {
  test('a metrics lookup outage never rejects the main action', async () => {
    const repository = new FakeAgentKernelRepository()
    repository.findOpenObjective = async () => { throw new Error('metrics lookup unavailable') }
    await expect(recordObjectiveMetrics({ repository }, { id: 'session' }, { turnCount: 1 })).resolves.toBeUndefined()
  })
  test('a first message becomes an item, and instant tools feed the same segment', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    const { advances, turn, entries } = await h.segment(threadId, [
      { text: 'Understood.', calls: [{ name: 'set_brief', args: { items: [{ label: 'length', value: '30s' }], assumptions: ['vertical'] } },
        { name: 'update_plan', args: { items: [{ id: 'p1', title: 'Script', status: 'active' }] } }] },
      { text: 'Writing the script next.' },
    ], { text: 'make an ad', messageId: firstMessageId })
    expect(turn.system).toContain('You make demo videos.')
    expect(turn.system).toContain('## Demo')
    expect(turn.system).toContain('ads: Ad structure.')
    expect(turn.tools.map(tool => tool.name)).toEqual(['update_plan', 'set_brief', 'finish_work', 'report_blocked', 'ask_user', 'read_material', 'load_guide', 'read_session_history', 'read_result', 'write_script', 'generate_clips', 'grade_clips', 'plan_and_render', 'cut_draft', 'read_demo'])
    expect(advances.map(advance => advance.continue)).toEqual([true, false])
    // The second step read the state the first step's tools wrote.
    expect(h.stateText(entries)).toContain('length: 30s')
    expect(h.stateText(entries)).toContain('[active] p1 Script')
    const session = await h.kernel.sessions.get('acct', (await h.repository.findSessionByThread(threadId))!.id)
    expect(session.status).toBe('idle')
    expect(session.brief.assumptions).toEqual(['vertical'])
    expect(session.plan).toEqual({ done: 0, total: 1 })
  })

  test('a conversation with an unfinished plan is reminded once when a run would end without any tool call', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start()
    await h.repository.updateSession(session.id, { plan: [{ id: 'clips', title: 'Generate the clips', status: 'pending' }] })
    const { advances } = await h.segment(threadId, [{ text: 'Starting the clips now.' }, { text: '' }], { text: 'make an ad', messageId: firstMessageId })
    expect(advances.map(advance => advance.continue)).toEqual([true, false])
    // The answer to the reminder is shown only if it acts.
    expect(advances[0]?.holdText).toBe(true)
    const items = await h.repository.listItems(session.id, 0)
    const reminders = items.filter(item => item.kind === 'notice' && item.payload.reason === 'idle_with_open_plan')
    expect(reminders).toHaveLength(1)
    expect(String(reminders[0]?.payload.text)).toContain('clips Generate the clips')
    const state = await h.repository.findSessionById(session.id)
    expect(state?.workMode).toBe('conversation')
    expect(state?.status).toBe('idle')
  })

  test('the reminder can lead to the real call, and a run that already acted is not reminded', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start()
    await h.repository.updateSession(session.id, { plan: [{ id: 'read', title: 'Read the workspace', status: 'active' }] })
    const reminded = await h.segment(threadId, [{ text: 'Reading it now.' }, { calls: [{ name: 'read_demo' }] }, { text: 'Read.' }],
      { text: 'make an ad', messageId: firstMessageId })
    expect(reminded.advances.map(advance => advance.continue)).toEqual([true, true, false])
    expect(h.stateText(reminded.entries)).toContain('last tool call: read_demo (ok)')
    const items = await h.repository.listItems(session.id, 0)
    expect(items.filter(item => item.kind === 'notice' && item.payload.reason === 'idle_with_open_plan')).toHaveLength(1)
  })

  test('no reminder without an unfinished plan, or while work waits in the background', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    const plain = await h.segment(threadId, [{ text: 'A 30 second ad usually has five shots.' }], { text: 'how long?', messageId: firstMessageId })
    expect(plain.advances.map(advance => advance.continue)).toEqual([false])
    expect(plain.advances[0]?.holdText).toBeUndefined()
  })

  test('the state says what last actually ran and how many replies since called no tool', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    await h.segment(threadId, [{ calls: [{ name: 'read_demo' }] }, { text: 'Clips are being generated.' }], { text: 'make an ad', messageId: firstMessageId })
    const { entries } = await h.segment(threadId, [{ text: 'Done.' }])
    expect(h.stateText(entries)).toContain('last tool call: read_demo (ok); replies since then that called no tool: 1')
  })

  test('readable calls run when another call in the same block could not be read', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    const { advances } = await h.segment(threadId, [
      { calls: [{ name: 'read_demo' }], problem: 'Action 2 has no "tool" name.', repaired: true },
      { text: 'Done.', calls: [{ name: 'finish_work', args: { summary: 'Done.' } }] },
    ])
    expect(advances[0]?.continue).toBe(true)
    expect(advances[0]?.calls?.map(call => call.name)).toEqual(['read_demo'])
    const items = await h.repository.listItems(session.id, 0)
    expect(items.some(item => item.kind === 'notice' && String(item.payload.text).startsWith('Part of the actions in your last reply could not be read'))).toBe(true)
    const assistant = items.find(item => item.kind === 'assistant' && item.payload.problem)
    expect(assistant?.payload).toMatchObject({ protocol: 'envelope', repaired: true })
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.objective?.metrics).toMatchObject({ envelopeStepCount: 2, envelopeRepairCount: 1, envelopeProblemCount: 1, nativeStepCount: 0 })
  })

  test('a tool refused before anything happened fails with its reason instead of an unknown outcome', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task', autonomy: 'auto', budgetCredits: 1_000 })
    h.state.reject = 'No AI connection can run the model seedance (AI_CREDENTIAL_MISSING).'
    h.state.script = 1
    const { advances } = await h.segment(threadId, [{ calls: [{ name: 'generate_clips', args: { count: 2 } }] }, { text: 'No video connection.' }])
    expect(advances[0]?.calls?.[0]).toMatchObject({ name: 'generate_clips', status: 'error', summary: expect.stringContaining('AI_CREDENTIAL_MISSING') })
    expect(await h.repository.listUnknownToolCalls(session.id)).toEqual([])
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.workStatus).not.toBe('reconciling')
    expect(detail.objective?.metrics).toMatchObject({ toolFailureCount: 1, unknownOutcomeCount: 0 })
  })

  test('a job does not start while what it reads is being remade, nor remakes what a running job reads; another run of the same tool does', async () => {
    const withReader = () => createHarness()
    const forward = withReader()
    const first = await forward.start({ mode: 'task', autonomy: 'auto', budgetCredits: 1_000 })
    forward.state.script = 1
    const { advances } = await forward.segment(first.threadId, [
      { calls: [{ name: 'generate_clips', args: { count: 1 } }, { name: 'grade_clips', args: { count: 1 } }, { name: 'generate_clips', args: { count: 2 } }] }, { text: 'Waiting.' }])
    expect(advances[0]?.calls?.[0]).toMatchObject({ status: 'started' })
    expect(advances[0]?.calls?.[1]).toMatchObject({ status: 'waiting_dependency', summary: expect.stringContaining('Not started: Clips ×1 is still producing clips') })
    expect(advances[0]?.calls?.[2]).toMatchObject({ status: 'started' })
    // The other direction: what a running job reads is not remade under it.
    const backward = withReader()
    const second = await backward.start({ mode: 'task', autonomy: 'auto', budgetCredits: 1_000 })
    backward.state.script = 1
    const reverse = await backward.segment(second.threadId, [
      { calls: [{ name: 'grade_clips', args: { count: 1 } }, { name: 'generate_clips', args: { count: 1 } }] }, { text: 'Waiting.' }])
    expect(reverse.advances[0]?.calls?.[0]).toMatchObject({ status: 'started' })
    expect(reverse.advances[0]?.calls?.[1]).toMatchObject({ status: 'waiting_dependency', summary: expect.stringContaining('is still working from the current clips') })
  })

  test('a job waits while an approval for what it reads is open', async () => {
    const h = createHarness()
    const { threadId } = await h.start({ mode: 'task', autonomy: 'checkpoint', budgetCredits: 1_000 })
    h.state.script = 1
    const { advances } = await h.segment(threadId, [{ calls: [{ name: 'generate_clips', args: { count: 1 } }] }])
    expect(advances[0]?.calls?.[0]).toMatchObject({ status: 'awaiting_approval' })
    const next = await h.segment(threadId, [{ calls: [{ name: 'grade_clips', args: { count: 2 } }] }, { text: 'Waiting.' }])
    expect(next.advances[0]?.calls?.[0]).toMatchObject({ status: 'waiting_dependency', summary: expect.stringContaining("waits for the person's approval") })
  })

  test('a provider that fails before answering costs the task a pause, not the task; a second failure in a row ends it', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    const fail = async (runId: string) => {
      const turn = await h.kernel.turns.open({ threadId, runId, assistantMessageId: `assistant_${runId}`, locale: 'en' })
      expect(turn).toBeDefined()
      await h.kernel.turns.settle({ threadId, runId, status: 'failed', errorCode: 'AI_PROVIDER_REQUEST_FAILED' })
    }
    await fail('run_provider_1')
    let state = await h.repository.findSessionById(session.id)
    expect(state).toMatchObject({ workStatus: 'working', lastRunFailed: true, wakePending: false })
    expect(Date.parse(state!.checkAt!)).toBeGreaterThan(Date.now() + 30_000)
    const notices = (await h.repository.listItems(session.id, 0)).filter(item => item.kind === 'notice' && String(item.payload.text).startsWith('The model provider failed before answering'))
    expect(notices).toHaveLength(1)
    await fail('run_provider_2')
    state = await h.repository.findSessionById(session.id)
    expect(state).toMatchObject({ workStatus: 'failed', workStopReason: 'AI_PROVIDER_REQUEST_FAILED' })
  })

  for (const code of ['AI_PROVIDER_UNAVAILABLE', 'AI_OUTPUT_INTERRUPTED', 'CHAT_RUN_INTERRUPTED']) {
    test(`explicit resume after ${code} keeps the same goal and allows another recovery after a second outage`, async () => {
      const h = createHarness(() => undefined)
      const { threadId, session } = await h.start({ mode: 'task', budgetCredits: 120 })
      const fail = async (runId: string) => {
        const turn = await h.kernel.turns.open({ threadId, runId, assistantMessageId: 'assistant_' + runId, locale: 'en' })
        expect(turn).toBeDefined()
        await h.kernel.turns.settle({ threadId, runId, status: 'failed', errorCode: code })
      }
      for (const attempt of [1, 2]) {
        await fail('run_' + attempt)
        expect((await h.kernel.sessions.get('acct', session.id)).objective?.retryAt).toBeDefined()
        await fail('retry_' + attempt)
        const failed = await h.kernel.sessions.get('acct', session.id)
        expect(failed).toMatchObject({ workStatus: 'failed', objective: { status: 'failed', stopReason: code } })
        expect(await h.kernel.wake.recoverObjective(session.id)).toBe(false)
        const resumed = await h.kernel.sessions.update('acct', session.id, { resume: true, expected: failed.control! })
        expect(resumed).toMatchObject({ threadId, workGoal: session.workGoal, workStatus: 'working',
          control: { ...failed.control, controlRevision: failed.objective!.controlRevision + 1 },
          objective: { id: session.objective!.id, status: 'active', revision: session.objective!.revision, metrics: { resumeCount: attempt } } })
        expect(resumed.workStopReason).toBeUndefined()
        expect(resumed.objective?.stopReason).toBeUndefined()
        expect(resumed.objective?.retryAt).toBeUndefined()
        expect((await h.repository.findSessionById(session.id))?.lastRunFailed).toBe(false)
        const notices = (await h.repository.listItems(session.id, 0)).filter(item => item.payload.reason === 'person_resumed')
        expect(notices).toHaveLength(attempt)
        expect(notices.at(-1)?.payload.text).toContain(code)
        expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(attempt)
      }
    })
  }

  test('a late unknown tool receipt still fences an explicit retry of a failed goal', async () => {
    const h = createHarness(() => undefined)
    const { session, threadId } = await h.start({ mode: 'task' })
    const objective = session.objective!
    await h.kernel.turns.open({ threadId, runId: 'run', assistantMessageId: 'assistant', locale: 'en' })
    await h.repository.recordToolIntent({ id: 'unconfirmed', sessionId: session.id, objectiveId: objective.id,
      objectiveRevision: objective.revision, callId: 'unconfirmed', name: 'write_script', args: {}, argsHash: 'unconfirmed',
      idempotencyKey: `${session.id}:unconfirmed`, timestamp: '2025-01-01T00:00:00.000Z' })
    await h.kernel.turns.settle({ threadId, runId: 'run', status: 'failed', errorCode: 'AI_CREDENTIAL_MISSING' })
    const failed = await h.kernel.sessions.get('acct', session.id)
    expect(failed.workStatus).toBe('failed')
    const timestamp = new Date().toISOString()
    await h.repository.markToolCallUnknown(session.id, 'unconfirmed', { timestamp, intentStaleBefore: timestamp })
    const retried = await h.kernel.sessions.update('acct', session.id, { expected: failed.control!, resume: true })
    expect(retried).toMatchObject({ workStatus: 'reconciling', objective: { id: objective.id, status: 'reconciling' } })
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(0)
    expect(await h.repository.findSessionById(session.id)).toMatchObject({ wakePending: false })
  })

  test('a cancelled goal cannot be resumed even with the current control version', async () => {
    const h = createHarness()
    const { session } = await h.start({ mode: 'task' })
    await h.repository.updateObjective(session.objective!.id, { status: 'cancelled' })
    await expect(h.kernel.sessions.update('acct', session.id, { expected: session.control!, resume: true }))
      .rejects.toMatchObject({ status: 409, code: 'AGENT_OBJECTIVE_CANCELLED' })
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(0)
  })

  test('a turn the service lost to a restart keeps the task going and says what happened (design 35)', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    await h.kernel.turns.open({ threadId, runId: 'run_lost', assistantMessageId: 'assistant_run_lost', locale: 'en' })
    await h.kernel.turns.settle({ threadId, runId: 'run_lost', status: 'failed', errorCode: 'CHAT_RUN_INTERRUPTED' })
    const state = await h.repository.findSessionById(session.id)
    expect(state).toMatchObject({ workStatus: 'working', lastRunFailed: true })
    expect(Date.parse(state!.checkAt!)).toBeGreaterThan(Date.now() + 30_000)
    const notices = (await h.repository.listItems(session.id, 0)).filter(item => item.kind === 'notice' && String(item.payload.text).startsWith('The service running this turn stopped'))
    expect(notices).toHaveLength(1)
  })

  test('the pending retry after a provider fault is shown with its time, and stopping cancels it', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    await h.kernel.turns.open({ threadId, runId: 'run_retry', assistantMessageId: 'assistant_run_retry', locale: 'en' })
    await h.kernel.turns.settle({ threadId, runId: 'run_retry', status: 'failed', errorCode: 'AI_PROVIDER_REQUEST_FAILED' })
    const state = (await h.repository.findSessionById(session.id))!
    expect((await h.kernel.sessions.get('acct', session.id)).objective?.retryAt).toBe(state.checkAt)
    const stopped = await h.kernel.sessions.stop('acct', session.id, { cancelJobs: false })
    expect(stopped.objective?.retryAt).toBeUndefined()
    // Once the retry is due, the stopped task is not picked up again.
    const past = new Date(Date.now() - 3_600_000).toISOString()
    await h.repository.updateSession(session.id, { checkAt: past, lastActivityAt: past })
    expect(await h.kernel.wake.recoverObjective(session.id)).toBe(false)
    expect((await h.repository.findSessionById(session.id))).toMatchObject({ paused: true, wakePending: false })
    // Control: the same due retry in a task nobody stopped is picked up.
    const other = createHarness()
    const started = await other.start({ mode: 'task' })
    await other.kernel.turns.open({ threadId: started.threadId, runId: 'run_retry', assistantMessageId: 'assistant_run_retry', locale: 'en' })
    await other.kernel.turns.settle({ threadId: started.threadId, runId: 'run_retry', status: 'failed', errorCode: 'AI_PROVIDER_REQUEST_FAILED' })
    await other.repository.updateSession(started.session.id, { checkAt: past, lastActivityAt: past })
    expect(await other.kernel.wake.recoverObjective(started.session.id)).toBe(true)
  })

  test('what the person set up when starting is applied to the workspace at once; a pack without setup stays lazy', async () => {
    const h = createHarness()
    const created = await h.kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo', setup: { demo: { realPersonMode: true } } }, 'en')
    expect((await h.repository.findSessionById(created.session.id))?.workspaces.demo?.ref).toEqual({ id: `ws_${created.session.id}`, setup: { realPersonMode: true } })
    const plain = await h.kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo' }, 'en')
    expect((await h.repository.findSessionById(plain.session.id))?.workspaces.demo).toBeUndefined()
    expect(h.kernel.sessions.catalog()[0]?.packs).toEqual(['demo'])
    // A session opened early (to attach files) takes its setup with the first message; one set up already keeps its own.
    await h.kernel.sessions.update('acct', plain.session.id, { setup: { demo: { realPersonMode: false } } })
    expect((await h.repository.findSessionById(plain.session.id))?.workspaces.demo?.ref).toEqual({ id: `ws_${plain.session.id}`, setup: { realPersonMode: false } })
    await h.kernel.sessions.update('acct', created.session.id, { setup: { demo: { realPersonMode: false } } })
    expect((await h.repository.findSessionById(created.session.id))?.workspaces.demo?.ref).toEqual({ id: `ws_${created.session.id}`, setup: { realPersonMode: true } })
  })

  test('a tool only the person runs is not offered to the model, and the model cannot call it; the person can', async () => {
    const h = createHarness()
    h.pack.tools.find(tool => tool.name === 'grade_clips')!.personOnly = true
    h.pack.tools.find(tool => tool.name === 'grade_clips')!.direct = true
    const { threadId, session } = await h.start({ mode: 'task', autonomy: 'auto', budgetCredits: 1_000 })
    const { turn, advances } = await h.segment(threadId, [{ calls: [{ name: 'grade_clips', args: { count: 1 } }] }, { text: 'Done.' }])
    expect(turn.tools.map(tool => tool.name)).not.toContain('grade_clips')
    expect(advances[0]?.calls?.[0]).toMatchObject({ status: 'error', summary: expect.stringContaining('No tool named grade_clips') })
    expect((await h.kernel.actions.run('acct', session.id, { tool: 'grade_clips', args: { count: 1 }, clientRequestId: 'person-0001' })).status).toBe('started')
  })

  test('A11: a paid panel tool with no planned handler cannot raise a budget or start work', async () => {
    const h = createHarness()
    const { session } = await h.start({ mode: 'conversation', autonomy: 'checkpoint', budgetCredits: 50 })
    h.state.script = 1
    const clips = h.pack.tools.find(tool => tool.name === 'generate_clips')!
    expect(await h.kernel.actions.estimate('acct', session.id, { tool: 'generate_clips', args: { count: 2 } })).toEqual({ refusal: 'generate_clips cannot be run directly.', refusalCode: 'unknown_tool' })
    clips.direct = true
    // Even a misconfigured or changed pack cannot expose the old, unquoted top-up path.
    const input = { tool: 'generate_clips', args: { count: 2 }, clientRequestId: 'unplanned-spend' }
    expect(await h.kernel.actions.estimate('acct', session.id, input)).toMatchObject({ refusalCode: 'plan_required' })
    expect(await h.kernel.actions.run('acct', session.id, input)).toMatchObject({ status: 'error', code: 'plan_required' })
    expect(await h.repository.listRunningJobs(session.id)).toHaveLength(0)
    expect((await h.repository.findSessionById(session.id))?.budgetCredits).toBe(50)
    expect(h.state.executed).toEqual([])
  })

  test('a non-billable panel job needs no model step or gate, runs once, and leaves a notice', async () => {
    const h = createHarness()
    const { session } = await h.start({ mode: 'conversation', autonomy: 'checkpoint', budgetCredits: 50 })
    h.pack.tools.find(tool => tool.name === 'grade_clips')!.direct = true
    expect(await h.kernel.actions.estimate('acct', session.id, { tool: 'grade_clips', args: { count: 2 } })).toEqual({})
    const first = await h.kernel.actions.run('acct', session.id, { tool: 'grade_clips', args: { count: 2 }, clientRequestId: 'request-0001' })
    expect(first.status).toBe('started')
    const again = await h.kernel.actions.run('acct', session.id, { tool: 'grade_clips', args: { count: 2 }, clientRequestId: 'request-0001' })
    expect(again.status).toBe('started')
    expect(await h.repository.listRunningJobs(session.id)).toHaveLength(1)
    expect(await h.repository.listOpenGates(session.id)).toEqual([])
    expect((await h.repository.findSessionById(session.id))?.budgetCredits).toBe(50)
    const notices = (await h.repository.listItems(session.id, 0)).filter(item => item.kind === 'notice' && item.payload.reason === 'direct_action')
    expect(notices[0]?.payload.text).toContain('The person ran grade_clips themselves')
    expect(await h.kernel.actions.run('acct', session.id, { tool: 'grade_clips', args: { count: 'x' }, clientRequestId: 'request-0002' })).toMatchObject({ status: 'error', code: 'invalid_arguments' })
  })

  test('a panel action still runs after the objective stopped: a blocked objective does not own the person\'s click', async () => {
    const h = createHarness(() => {})
    const { session, threadId } = await h.start({ mode: 'task', autonomy: 'auto', budgetCredits: 1_000 })
    await h.segment(threadId, [{ calls: [{ name: 'report_blocked', args: { reason: 'The stitching service failed.' } }] }])
    expect((await h.repository.findSessionById(session.id))?.workStatus).toBe('blocked')
    const grade = h.pack.tools.find(tool => tool.name === 'grade_clips')!
    grade.direct = true
    const result = await h.kernel.actions.run('acct', session.id, { tool: 'grade_clips', args: { count: 1 }, clientRequestId: 'person-blocked-1' })
    expect(result.status).toBe('started')
    const call = (await h.repository.listItems(session.id, 0)).find(item => item.kind === 'notice' && item.payload.reason === 'direct_action')
    expect(call).toBeDefined()
    // The model's own calls are still fenced by the stopped objective.
    const { advances } = await h.segment(threadId, [{ calls: [{ name: 'grade_clips', args: { count: 1 } }] }])
    expect(advances[0]?.calls?.[0]?.status).toBe('error')
  })

  test('a local tool that throws fails plainly: it started nothing outside, so nothing waits for reconciliation', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    h.state.scriptFails = true
    h.pack.tools.find(tool => tool.name === 'write_script')!.local = true
    const { advances } = await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'x' } }] }, { text: 'Saving failed.' }])
    expect(advances[0]?.calls?.[0]).toMatchObject({ status: 'error', summary: expect.stringContaining('write_script failed: settings could not be saved') })
    expect(await h.repository.listUnknownToolCalls(session.id)).toEqual([])
    expect((await h.kernel.sessions.get('acct', session.id)).workStatus).not.toBe('reconciling')
  })

  test('task mode retries one silent turn, then exposes a stalled objective', async () => {
    const h = createHarness()
    const { threadId } = await h.start({ mode: 'task' })
    const session = (await h.repository.findSessionByThread(threadId))!
    await h.repository.updateSession(session.id, { plan: [{ id: 'next', title: 'Next action', status: 'active' }] })

    await h.segment(threadId, [{ text: 'I will continue.' }])
    let state = await h.repository.findSessionById(session.id)
    expect(state?.workStatus).toBe('working')
    expect(state?.noProgressCount).toBe(1)
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(1)

    await h.segment(threadId, [{ text: 'I still have no action.' }])
    state = await h.repository.findSessionById(session.id)
    expect(state?.workStatus).toBe('stalled')
    expect(state?.workStopReason).toContain('without making progress')
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.objective?.metrics).toMatchObject({ turnCount: 2, modelCallCount: 2, noProgressCorrectionCount: 1, stalledCount: 1 })
  })

  test('a progress claim without a structured generation call is not evidence of submission', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })

    await h.segment(threadId, [{ text: '已提交生成请求。' }])
    let detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.workStatus).toBe('working')
    expect(detail.noProgressCount).toBe(1)
    expect(detail.gates).toHaveLength(0)
    expect(detail.jobs).toHaveLength(0)
    expect(h.state.executed.filter(entry => entry.startsWith('generate_clips'))).toEqual([])

    // The correction path gives the model one chance to emit the real call. Repeating the
    // claim still cannot settle the task as completed; it becomes explicitly stalled instead.
    await h.segment(threadId, [{ text: '生成请求已经提交。' }])
    detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.workStatus).toBe('stalled')
    expect(detail.status).toBe('idle')
    expect(detail.objective?.status).toBe('stalled')
    expect(detail.workStopReason).toContain('without making progress')
  })

  test('no-progress correction and stall are durable before post-commit callbacks run', async () => {
    const h = createHarness(() => undefined)
    const { threadId } = await h.start({ mode: 'task' })
    const session = (await h.repository.findSessionByThread(threadId))!
    await h.segment(threadId, [{ text: 'I will continue.' }])
    expect(await h.repository.findSessionById(session.id)).toMatchObject({ workStatus: 'working', noProgressCount: 1, wakePending: true })
    expect([...h.repository.outbox.values()].some(event => event.kind === 'session.wake' && event.sessionId === session.id)).toBe(true)
    await h.kernel.turns.settle({ threadId, runId: 'run_1', status: 'succeeded' })
    expect(await h.repository.findSessionById(session.id)).toMatchObject({ workStatus: 'working', noProgressCount: 1 })

    await h.segment(threadId, [{ text: 'Still no action.' }])
    expect(await h.repository.findSessionById(session.id)).toMatchObject({ workStatus: 'stalled', noProgressCount: 2, wakePending: false })
    expect((await h.repository.findOpenObjective(session.id))?.status).toBe('stalled')
    expect([...h.repository.outbox.values()].some(event => event.kind === 'objective.stalled' && event.sessionId === session.id)).toBe(true)
  })

  test('a historical conversation enters task mode only after an explicit user action', async () => {
    const h = createHarness()
    const { threadId } = await h.start()
    const session = (await h.repository.findSessionByThread(threadId))!

    let detail = await h.kernel.sessions.update('acct', session.id, { mode: 'task', workGoal: 'Finish the ad' })
    expect(detail.workMode).toBe('task')
    expect(detail.workStatus).toBe('working')
    expect(detail.workGoal).toBe('Finish the ad')
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(1)

    await h.repository.updateSession(session.id, { workStatus: 'stalled', workStopReason: 'waiting for review', noProgressCount: 2 })
    detail = await h.kernel.sessions.update('acct', session.id, { resume: true })
    expect(detail.workStatus).toBe('working')
    expect(detail.noProgressCount).toBe(0)
  })

  test('task supervision also stops empty plans and repeated failed calls', async () => {
    const empty = createHarness()
    const started = await empty.start({ mode: 'task' })
    await empty.segment(started.threadId, [{ text: 'Continuing.' }])
    await empty.segment(started.threadId, [{ text: 'Continuing.' }])
    const stopped = await empty.kernel.sessions.get('acct', started.session.id)
    expect(stopped.workStatus).toBe('stalled')
    expect(stopped.noProgressCount).toBe(2)
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    const calls = [{ name: 'missing_tool', args: {} }]
    await h.segment(threadId, [{ text: 'Continuing.', calls }])
    await h.segment(threadId, [{ text: 'Continuing.', calls }])
    await h.segment(threadId, [{ text: 'Continuing.', calls }])
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.workStatus).toBe('stalled')
    expect(detail.noProgressCount).toBe(2)
    expect(AgentSessionResponseSchema.parse({ session: detail }).session.workStopReason).toContain('without making progress')
  })

  test('repeating an unchanged successful read eventually stops a delegated task', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    await h.segment(threadId, [{ calls: [{ name: 'read_demo', args: {} }] }])
    await h.segment(threadId, [{ calls: [{ name: 'read_demo', args: {} }] }])
    await h.segment(threadId, [{ calls: [{ name: 'read_demo', args: {} }] }])
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.workStatus).toBe('stalled')
    expect(detail.noProgressCount).toBe(2)
  })

  test('automatic continuation starts a fresh scheduling segment after the previous allowance is spent', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    await h.repository.updateSession(session.id, { turnSteps: 40 })
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'continue' } }] }])
    expect((await h.repository.findSessionById(session.id))?.turnSteps).toBe(0)
    expect((await h.repository.findSessionById(session.id))?.workStatus).toBe('working')
  })

  test('a delegated task can exceed forty steps across segments and explicitly deliver its artifact', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    for (let segment = 0; segment < 5; segment += 1) {
      const played = await h.segment(threadId, Array.from({ length: 12 }, () => ({ calls: [{ name: 'write_script', args: { request: 'Improve the draft' } }] })))
      expect(played.turn.maxSteps).toBe(12)
      expect(played.advances).toHaveLength(12)
    }
    await h.segment(threadId, [{ calls: [{ name: 'finish_work', args: { summary: 'Delivered the script.', artifactRefs: ['demo:script'] } }] }])
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.workStatus).toBe('completed')
    expect(detail.objective?.metrics.modelCallCount).toBe(61)
    expect(h.state.script).toBe(60)
  })

  test('an artifact named by its id is read as pack:kind, and a refusal lists the ones that exist', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task', autonomy: 'auto' })
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'Draft' } }] }])
    const refused = await h.segment(threadId, [{ calls: [{ name: 'finish_work', args: { summary: 'Delivered.', artifactRefs: ['media_unknown'], unmet: [] } }] }])
    expect(refused.advances[0]?.calls?.[0]).toMatchObject({ status: 'error' })
    expect(refused.advances[0]?.calls?.[0]?.summary).toContain('the ones that exist now: demo:script')
    await h.segment(threadId, [{ calls: [{ name: 'finish_work', args: { summary: 'Delivered.', artifactRefs: ['doc_script_1'], unmet: [] } }] }])
    const done = (await h.repository.listItems(session.id, 0)).find(item => item.kind === 'notice' && item.payload.type === 'objective_completed')!
    expect(done.payload).toMatchObject({ artifactRefs: ['demo:script'], verified: true })
    expect((await h.kernel.sessions.get('acct', session.id)).workStatus).toBe('completed')
  })

  test('B10: reject an ambiguous version suffix and check structured versions', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task', autonomy: 'auto' })
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'Draft' } }] }])
    for (const ref of ['script:v1', 'demo:script:v1', { pack: 'demo', kind: 'script', version: 2 }]) {
      const refused = await h.segment(threadId, [{ calls: [{ name: 'finish_work', args: { summary: 'Delivered.', artifactRefs: [ref], unmet: [] } }] }])
      expect(refused.advances[0]?.calls?.[0]?.status).toBe('error')
    }
    await h.segment(threadId, [{ calls: [{ name: 'finish_work', args: { summary: 'Delivered.', artifactRefs: [{ pack: 'demo', kind: 'script', version: 1 }], unmet: [] } }] }])
    const done = (await h.repository.listItems(session.id, 0)).find(item => item.kind === 'notice' && item.payload.type === 'objective_completed')!
    expect(done.payload).toMatchObject({ artifactRefs: ['demo:script'], verified: true })
  })

  test('correcting the objective supersedes an earlier approval without executing or accepting it', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'Draft' } }] }, { calls: [{ name: 'generate_clips', args: { count: 1 } }] }])
    const [gate] = await h.repository.listOpenGates(session.id)
    expect(gate?.objectiveRevision).toBe(1)
    await h.kernel.sessions.update('acct', session.id, { workGoal: 'Make a still image instead' })
    await expect(h.kernel.gates.resolve('acct', 'user', session.id, gate!.id, { decision: 'approve' })).rejects.toMatchObject({ status: 409 })
    expect((await h.repository.findGate(session.id, gate!.id))?.status).toBe('superseded')
    expect(h.state.executed.filter(entry => entry.startsWith('generate_clips:'))).toHaveLength(0)
    expect((await h.kernel.sessions.get('acct', session.id)).objective?.metrics).toMatchObject({ approvalRequestedCount: 1, approvalAcceptedCount: 0, userCorrectionCount: 1 })
  })

  test('accepted completion and blocking end the model loop and cancel later calls in the batch', async () => {
    for (const name of ['finish_work', 'report_blocked']) {
      const h = createHarness(() => {})
      const { session, threadId } = await h.start({ mode: 'task' })
      const summary = name === 'finish_work' ? 'The answer is ready.' : 'The required source is missing.'
      const { advances } = await h.segment(threadId, [{ calls: [
        { name, args: name === 'finish_work' ? { summary } : { reason: summary } },
        { name: 'write_script', args: { request: 'This must never execute.' } },
      ] }])
      expect(advances[0]).toMatchObject({ continue: false, finalText: summary })
      expect(h.state.executed).toHaveLength(0)
      expect((await h.repository.findSessionById(session.id))?.workStatus).toBe(name === 'finish_work' ? 'completed' : 'blocked')
      expect(danglingCalls(await h.repository.listItems(session.id, 0) as SessionItem[])).toHaveLength(0)
      expect(advances[0]?.calls?.map(call => call.status)).toEqual(['ok', 'error'])
    }
  })

  test('a correction racing an approved action is fenced again before claiming the side effect', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'Draft' } }] }, { calls: [{ name: 'generate_clips', args: { count: 1 } }] }])
    const [gate] = await h.repository.listOpenGates(session.id)
    const startToolCall = h.repository.startToolCall.bind(h.repository)
    h.repository.startToolCall = async (...args) => {
      await h.repository.ensureObjective({ sessionId: session.id, accountId: 'acct', goal: 'Changed while the approval was being applied' })
      return startToolCall(...args)
    }
    await h.kernel.gates.resolve('acct', 'user', session.id, gate!.id, { decision: 'approve' })
    expect(h.state.executed.filter(entry => entry.startsWith('generate_clips:'))).toHaveLength(0)
    expect((await h.repository.findToolCall(session.id, gate!.callId!))?.status).toBe('cancelled')
  })

  test('correcting a paused goal preserves the pause, and explicit resume restores the step allowance', async () => {
    const h = createHarness()
    const { session } = await h.start({ mode: 'task' })
    await h.kernel.sessions.update('acct', session.id, { paused: true })
    await h.repository.updateSession(session.id, { turnSteps: 40 })
    const count = h.queued.length
    const paused = await h.kernel.sessions.update('acct', session.id, { workGoal: 'Make a shorter ad' })
    expect(paused.workStatus).toBe('paused')
    expect(paused.workGoal).toBe('Make a shorter ad')
    expect(h.queued).toHaveLength(count)

    const resumed = await h.kernel.sessions.update('acct', session.id, { resume: true })
    expect(resumed.workStatus).toBe('working')
    expect((await h.repository.findSessionById(session.id))?.turnSteps).toBe(0)
    expect(h.queued).toHaveLength(count + 1)
  })

  test('stopping a task fences automatic wakes even when a run settles later', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    await h.kernel.turns.open({ threadId, runId: 'late-run', assistantMessageId: 'late-reply' })
    await h.kernel.sessions.stop('acct', session.id, { cancelJobs: false })
    await h.kernel.turns.settle({ threadId, runId: 'late-run', status: 'cancelled' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect((await h.kernel.sessions.get('acct', session.id)).workStatus).toBe('paused')
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(0)
  })

  test('task controls reject contradictory actions and accept explicit initial goals', () => {
    expect(CreateAgentSessionSchema.parse({ agentKey: 'demo', mode: 'task', workGoal: 'Finish the ad' }).workGoal).toBe('Finish the ad')
    expect(UpdateAgentSessionSchema.safeParse({ resume: true, paused: true }).success).toBe(false)
    expect(UpdateAgentSessionSchema.safeParse({ resume: true, mode: 'conversation' }).success).toBe(false)
  })

  test('automatic tasks start without an admission budget, including upgrades', async () => {
    expect(CreateAgentSessionSchema.safeParse({ agentKey: 'demo', mode: 'task', autonomy: 'auto' }).success).toBe(true)
    const h = createHarness()
    const created = await h.start({ mode: 'task', autonomy: 'auto' })
    expect(created.session.budget.limit).toBeUndefined()
    const { session } = await h.start()
    const started = await h.kernel.sessions.update('acct', session.id, { autonomy: 'auto', mode: 'task', workGoal: 'Finish the ad' })
    expect(started).toMatchObject({ workMode: 'task', workGoal: 'Finish the ad' })
    expect(started.budget.limit).toBeUndefined()
    await h.kernel.sessions.update('acct', session.id, { budgetCredits: 100 })
    const limited = (await h.repository.findSessionById(session.id))!
    expect((await h.repository.findObjective(limited.activeObjectiveId!))?.budgetCredits).toBe(100)
    await h.kernel.sessions.update('acct', session.id, { budgetCredits: null })
    const cleared = (await h.repository.findSessionById(session.id))!
    expect(cleared.budgetCredits).toBeUndefined()
    expect((await h.repository.findObjective(cleared.activeObjectiveId!))?.budgetCredits).toBeUndefined()
  })

  test('HTTP task controls serialize work state and enforce the model operation guard before resuming', async () => {
    const h = createHarness()
    let denied = false
    const routes = createAgentKernelRoutes({ accounts: new AccountsService(new FakeAccountsRepository()), kernel: h.kernel,
      operationGuard: { assertActorAllowed: async () => { if (denied) throw new HttpError(403, 'ACCOUNT_BLOCKED', 'Blocked') } } })
    const app = new Hono<{ Variables: { 'mina.auth.actor': AuthActor } }>().use('*', async (c, next) => {
      c.set('mina.auth.actor', { accountId: 'acct', userId: 'user', role: 'user' })
      await next()
    }).route('/agents', routes)
    app.onError((error, c) => c.json({ error: error.message }, error instanceof HttpError ? error.status : 500))
    const request = (path: string, method: string, input: unknown) => app.request(path, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    })
    const created = await request('/agents/sessions', 'POST', { agentKey: 'demo', mode: 'task', workGoal: 'Finish the ad' })
    expect(created.status).toBe(201)
    const { session } = AgentSessionResponseSchema.parse(await created.json())
    expect(session).toMatchObject({ workMode: 'task', workStatus: 'idle', workGoal: 'Finish the ad', noProgressCount: 0 })
    const path = `/agents/sessions/${session.id}`
    denied = true
    expect((await request(path, 'PATCH', { resume: true })).status).toBe(403)
    expect(h.queued).toHaveLength(0)
    expect((await request(path, 'PATCH', { paused: true })).status).toBe(200)
    expect((await request(path, 'PATCH', { resume: true, paused: true })).status).toBe(400)
    denied = false
    const resumed = await request(path, 'PATCH', { resume: true })
    expect(resumed.status).toBe(200)
    expect(AgentSessionResponseSchema.parse(await resumed.json()).session.workStatus).toBe('working')
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(1)

    const trigger = h.queued.at(-1)!
    const threadId = session.threadId
    const turn = await h.kernel.turns.open({ threadId, runId: 'wake', assistantMessageId: 'answer', locale: 'en',
      trigger: { messageId: trigger.messageId, clientMessageId: trigger.clientMessageId!, role: 'system', text: 'wake', attachments: [] } })
    expect(turn).toBeDefined()
    await h.kernel.turns.settle({ threadId, runId: 'wake', status: 'failed', errorCode: 'AI_CREDENTIAL_MISSING' })
    const failed = await h.kernel.sessions.get('acct', session.id)
    expect(failed.workStatus).toBe('failed')
    const retry = { resume: true, expected: failed.control }
    denied = true
    expect((await request(path, 'PATCH', retry)).status).toBe(403)
    denied = false
    const accepted = await request(path, 'PATCH', retry)
    expect(accepted.status).toBe(200)
    expect(AgentSessionResponseSchema.parse(await accepted.json()).session).toMatchObject({
      workStatus: 'working', objective: { id: session.objective!.id, status: 'active' },
    })
    expect((await request(path, 'PATCH', retry)).status).toBe(409)
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(2)
  })

  test('the same message is read once however often its segment is retried', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    await h.segment(threadId, [{ text: 'a' }], { text: 'make an ad', messageId: firstMessageId })
    await h.segment(threadId, [{ text: 'b' }], { text: 'make an ad', messageId: firstMessageId })
    const session = (await h.repository.findSessionByThread(threadId))!
    expect((await h.repository.listItems(session.id, 0)).filter(item => item.kind === 'user')).toHaveLength(1)
  })

  test('a draft tool runs at once and creates the workspace on first use', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    const { advances } = await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'make an ad' } }] }, { text: 'Script is ready.' }], { text: 'make an ad', messageId: firstMessageId })
    expect(advances[0]?.calls?.[0]?.status).toBe('ok')
    expect(advances[0]?.cards).toEqual([{ namespace: 'agent', kind: 'artifact', id: 'demo:script', version: 1, label: 'Script' }])
    const session = (await h.repository.findSessionByThread(threadId))!
    expect(session.workspaces.demo?.ref).toEqual({ id: `ws_${session.id}` })
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.artifacts.find(artifact => artifact.kind === 'script')?.exists).toBe(true)
  })

  test('a tool whose prerequisite is missing answers with what is missing and who produces it', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    const { advances } = await h.segment(threadId, [{ calls: [{ name: 'generate_clips', args: { count: 2 } }] }], { text: 'make an ad', messageId: firstMessageId })
    expect(advances[0]?.calls?.[0]?.status).toBe('error')
    expect(advances[0]?.calls?.[0]?.summary).toContain('script (produced by write_script)')
    expect(advances[0]?.continue).toBe(true)
    expect(h.state.executed).toEqual([])
  })

  test('task details expose the current decision and background job as waiting reasons', async () => {
    const h = createHarness()
    const { threadId, firstMessageId, session } = await h.start({ mode: 'task' })
    await h.segment(threadId, [
      { calls: [{ name: 'write_script', args: { request: 'make an ad' } }] },
      { calls: [{ name: 'generate_clips', args: { count: 2 } }] },
    ], { text: 'make an ad', messageId: firstMessageId })

    let detail = await h.kernel.sessions.get('acct', session.id)
    const gate = detail.gates.find(entry => entry.status === 'open')!
    expect(detail.objective?.waitingFor?.decisions).toEqual([{ id: gate.id, kind: 'approval', title: 'Generate 2 clips' }])

    await h.kernel.gates.resolve('acct', 'user', session.id, gate.id, { decision: 'approve', grant: true })
    detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.objective?.waitingFor?.jobs).toMatchObject([{ id: detail.jobs[0]?.id, title: 'Clips ×2', progress: { done: 0, failed: 0, total: 2 } }])
  })

  test('a session read carries open and running records in full and only the recent settled ones; the rest page by id or cursor', async () => {
    const h = createHarness()
    const { session } = await h.kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo' }, 'en')
    const gateIds: string[] = [], jobIds: string[] = []
    const addGate = async (index: number, open: boolean) => {
      const { gate } = await h.repository.insertGate({ id: `gate_${String(index).padStart(2, '0')}`, sessionId: session.id, accountId: 'acct', kind: 'question',
        payload: { title: `Question ${index}`, summary: '' } })
      if (!open) await h.repository.resolveGate(gate.id, { status: 'answered', resolution: { text: 'yes' }, timestamp: new Date().toISOString() })
      gateIds.push(gate.id)
    }
    const addJob = async (index: number, running: boolean) => {
      const { job } = await h.repository.insertJob({ id: `job_${String(index).padStart(2, '0')}`, sessionId: session.id, accountId: 'acct', callId: `call_${index}`,
        pack: 'demo', tool: 'generate_clips', args: {}, title: `Clips ${index}`, totalTargets: 1, estimateCredits: 0 }, [])
      if (!running) await h.repository.completeJob(job.id, { status: 'succeeded', result: { summary: `done ${index}` }, timestamp: new Date().toISOString() })
      jobIds.push(job.id)
    }
    await addGate(0, true)
    for (let index = 1; index <= 30; index += 1) await addGate(index, false)
    await addGate(31, true)
    await addJob(0, true)
    for (let index = 1; index <= 25; index += 1) await addJob(index, false)

    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.records).toEqual({ gates: 32, jobs: 26 })
    expect(detail.openGates).toBe(2)
    expect(detail.activeJobs).toBe(1)
    // The oldest gate is still open, so it is carried; of the settled ones only the newest 20.
    expect(detail.gates.map(gate => gate.id)).toEqual(['gate_00', ...gateIds.slice(11, 31), 'gate_31'])
    expect(detail.jobs.map(job => job.id)).toEqual(['job_00', ...jobIds.slice(6)])

    const byId = await h.kernel.sessions.gatePage('acct', session.id, { ids: ['gate_03', 'gate_07', 'gate_missing'], limit: 50 })
    expect(byId.items.map(gate => [gate.id, gate.status])).toEqual([['gate_07', 'answered'], ['gate_03', 'answered']])
    expect(byId.nextCursor).toBeUndefined()

    const seen: string[] = []
    let cursor: string | undefined
    do {
      const page = await h.kernel.sessions.jobPage('acct', session.id, { limit: 10, ...(cursor ? { cursor } : {}) })
      expect(page.items.length).toBeLessThanOrEqual(10)
      seen.push(...page.items.map(job => job.id))
      cursor = page.nextCursor
    } while (cursor)
    expect(seen).toEqual([...jobIds].reverse())
    await expect(h.kernel.sessions.gatePage('other', session.id, { limit: 50 })).rejects.toMatchObject({ code: 'AGENT_SESSION_NOT_FOUND' })
  })

  test('task details expose unknown model usage and its reserved budget', async () => {
    const modelBudget: NonNullable<Parameters<typeof createAgentKernel>[0]['modelBudget']> = {
      reserve: async () => 'reserved', settle: async () => undefined,
      unknownUsage: async () => ({ count: 2, reservedCredits: 31.5, unpricedCount: 1 }),
    }
    const h = createHarness(undefined, {}, modelBudget)
    const { session } = await h.start({ mode: 'task' })
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.objective?.waitingFor?.modelUsage).toEqual({ unknownCalls: 2, reservedCredits: 31.5, unpricedCalls: 1 })
  })

  test('maintenance runs bounded trace reconciliation after expiring stale reservations', async () => {
    const order: string[] = []
    const modelBudget: NonNullable<Parameters<typeof createAgentKernel>[0]['modelBudget']> = {
      reserve: async () => 'reserved', settle: async () => undefined,
      markStaleUnknown: async () => { order.push('expire'); return 1 },
      reconcileSettledTraces: async ({ limit }) => { order.push(`reconcile:${limit}`); return 1 },
    }
    const h = createHarness(undefined, {}, modelBudget)
    await h.kernel.maintenance.advance()
    expect(order).toEqual(['expire', 'reconcile:100'])
  })

  test('spending asks first; approving runs the stored call, and its end wakes the session once', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    const first = await h.segment(threadId, [
      { calls: [{ name: 'write_script', args: { request: 'make an ad' } }] },
      { text: 'Generating.', calls: [{ name: 'generate_clips', args: { count: 2, basis: 'plan item p2' } }] },
    ], { text: 'make an ad', messageId: firstMessageId })
    expect(first.advances[1]?.calls?.[0]?.status).toBe('awaiting_approval')
    expect(first.advances[1]?.continue).toBe(false)
    const session = (await h.repository.findSessionByThread(threadId))!
    let detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.status).toBe('waiting_user')
    const gate = detail.gates.find(entry => entry.status === 'open')!
    expect(gate.payload).toMatchObject({ title: 'Generate 2 clips', estimate: { credits: 80 }, basis: 'plan item p2' })
    expect(h.state.executed.filter(entry => entry.startsWith('generate_clips'))).toEqual([])

    await h.kernel.gates.resolve('acct', 'user', session.id, gate.id, { decision: 'approve', grant: true })
    detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.status).toBe('waiting_jobs')
    expect(detail.granted).toEqual(['generate_clips'])
    expect(detail.budget.reserved).toBe(80)
    // Approval started background work, so the model is not asked to speak yet.
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(0)
    expect(h.posts.at(-1)?.cards[0]?.kind).toBe('job')
    await expect(h.kernel.gates.resolve('acct', 'user', session.id, gate.id, { decision: 'approve' })).rejects.toMatchObject({ code: 'AGENT_GATE_SETTLED' })

    const job = detail.jobs[0]!
    const targets = await h.repository.listTargets(job.id)
    await h.kernel.signals.targetSettled('clip', targets[0]!.refId, 'succeeded')
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(0)
    await h.kernel.signals.targetSettled('clip', targets[1]!.refId, 'succeeded')
    // A late duplicate of the same event changes nothing.
    await h.kernel.signals.targetSettled('clip', targets[1]!.refId, 'failed')
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(1)
    detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.jobs[0]).toMatchObject({ status: 'succeeded', progress: { done: 2, failed: 0, total: 2 }, summary: '2/2 clips ready.' })
    expect(detail.budget).toMatchObject({ reserved: 0, spent: 80 })
    const woken = await h.segment(threadId, [{ text: 'All clips are ready.' }])
    const transcript = woken.entries.filter(entry => entry.role === 'context').map(entry => entry.role === 'context' ? entry.text : '').join('\n')
    expect(transcript).toContain('The person approved generate_clips')
    expect(transcript).toContain('Background work finished: generate_clips')
    expect((await h.kernel.sessions.get('acct', session.id)).status).toBe('idle')
  })

  test('a job whose end opens a review does not wake the agent; the person\'s decision does, with both notices', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    await h.segment(threadId, [{ calls: [{ name: 'cut_draft', args: {} }] }])
    const job = (await h.kernel.sessions.get('acct', session.id)).jobs[0]!
    const [target] = await h.repository.listTargets(job.id)
    const before = h.queued.filter(entry => entry.kind === 'notice').length
    await h.kernel.signals.targetSettled('clip', target!.refId, 'succeeded')
    let detail = await h.kernel.sessions.get('acct', session.id)
    const review = detail.gates.find(gate => gate.kind === 'review' && gate.status === 'open')!
    expect(review).toBeDefined()
    // Nothing to do but wait for the person: no turn is spent saying so.
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(before)
    expect((await h.repository.findSessionById(session.id))?.wakePending).toBe(false)
    await h.kernel.gates.resolve('acct', 'user', session.id, review.id, { decision: 'pass' })
    expect(h.queued.filter(entry => entry.kind === 'notice').length).toBeGreaterThan(before)
    const woken = await h.segment(threadId, [{ text: 'Continuing.' }])
    const transcript = woken.entries.filter(entry => entry.role === 'context').map(entry => entry.role === 'context' ? entry.text : '').join('\n')
    expect(transcript).toContain('Background work finished: cut_draft')
    expect(transcript).toContain('reviewed and accepted')
    detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.jobs[0]?.status).toBe('succeeded')
    // Where the time went is kept on the objective.
    expect(detail.objective?.metrics).toMatchObject({ reviewWakeSkippedCount: 1, jobMs: expect.any(Number), personWaitMs: expect.any(Number), turnMs: expect.any(Number) })
  })

  test('a turn that ends before seeing what arrived during it is not reminded about progress', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    const turn = (await h.kernel.turns.open({ threadId, runId: 'mid-run', assistantMessageId: 'assistant_mid', locale: 'en' }))!
    await turn.advance({ text: 'Waiting for the storyboard review.', calls: [] })
    // The person's decision lands while this run is still going.
    const current = (await h.repository.findSessionById(session.id))!
    await h.repository.appendItems(current, [{ kind: 'notice', payload: { text: 'The person reviewed and accepted the storyboard.' } }])
    await h.repository.updateSession(session.id, { wakePending: true })
    await h.kernel.turns.settle({ threadId, runId: 'mid-run', status: 'succeeded' })
    const notices = (await h.repository.listItems(session.id, 0)).filter(item => item.kind === 'notice')
    expect(notices.some(item => item.payload.reason === 'no_progress')).toBe(false)
    expect((await h.repository.findSessionById(session.id))?.noProgressCount).toBe(0)
  })

  test('a target that fails on a passing fault is followed by its retry: the job waits on it and ends once, on the retry', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    await h.segment(threadId, [{ calls: [{ name: 'grade_clips', args: { count: 1 } }] }], { text: 'go', messageId: firstMessageId })
    const session = (await h.repository.findSessionByThread(threadId))!
    const job = (await h.kernel.sessions.get('acct', session.id)).jobs[0]!
    const [first] = await h.repository.listTargets(job.id)
    h.state.retries.set(first!.refId, 'retry_of_grade')
    await h.kernel.signals.targetSettled('clip', first!.refId, 'failed')
    let detail = await h.kernel.sessions.get('acct', session.id)
    // The first failure is not the result: the job now waits on the retry, and the model is not woken.
    expect(detail.jobs[0]).toMatchObject({ status: 'running', progress: { done: 0, failed: 0, total: 1 } })
    expect((await h.repository.listTargets(job.id)).map(target => target.refId)).toEqual(['retry_of_grade'])
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(0)
    // A late duplicate of the first run's event changes nothing.
    await h.kernel.signals.targetSettled('clip', first!.refId, 'failed')
    await h.kernel.signals.targetSettled('clip', 'retry_of_grade', 'succeeded')
    detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.jobs[0]).toMatchObject({ status: 'succeeded', summary: 'Graded by retry_of_grade.' })
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(1)
  })

  test('a retry that already ended before the job pointed at it settles the job at once; a failed retry is the result', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    await h.segment(threadId, [{ calls: [{ name: 'grade_clips', args: { count: 1 } }] }], { text: 'go', messageId: firstMessageId })
    const session = (await h.repository.findSessionByThread(threadId))!
    const job = (await h.kernel.sessions.get('acct', session.id)).jobs[0]!
    const [first] = await h.repository.listTargets(job.id)
    h.state.retries.set(first!.refId, 'retry_done')
    h.state.probed.set('retry_done', 'failed')
    await h.kernel.signals.targetSettled('clip', first!.refId, 'failed')
    expect((await h.kernel.sessions.get('acct', session.id)).jobs[0]).toMatchObject({ status: 'failed', summary: 'Grading failed.' })
  })

  test('work still running past a job\'s deadline is stopped and the job fails without a retry', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    await h.segment(threadId, [{ calls: [{ name: 'grade_clips', args: { count: 1 } }] }], { text: 'go', messageId: firstMessageId })
    const session = (await h.repository.findSessionByThread(threadId))!
    const job = (await h.kernel.sessions.get('acct', session.id)).jobs[0]!
    const [target] = await h.repository.listTargets(job.id)
    h.state.retries.set(target!.refId, 'never_used')
    h.repository.jobs.get(job.id)!.deadlineAt = new Date(Date.now() - 1_000).toISOString()
    await h.kernel.maintenance.advance()
    expect(h.state.cancelled).toEqual([target!.refId])
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.jobs[0]!.status).toBe('failed')
    expect(detail.jobs[0]!.summary).toStartWith('It ran past its time limit')
    expect(await h.repository.listTargets(job.id)).toEqual([])
  })

  test('a job whose second half starts from its first goes on with new targets and ends once', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    await h.segment(threadId, [{ calls: [{ name: 'plan_and_render', args: {} }] }], { text: 'go', messageId: firstMessageId })
    const session = (await h.repository.findSessionByThread(threadId))!
    const job = (await h.kernel.sessions.get('acct', session.id)).jobs[0]!
    const [plan] = await h.repository.listTargets(job.id)
    await h.kernel.signals.targetSettled('clip', plan!.refId, 'succeeded')
    let detail = await h.kernel.sessions.get('acct', session.id)
    // Still one job, still running, now waiting on the render; the model was not woken.
    expect(detail.jobs).toHaveLength(1)
    expect(detail.jobs[0]).toMatchObject({ status: 'running', progress: { done: 1, failed: 0, total: 2 } })
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(0)
    const render = (await h.repository.listTargets(job.id)).find(target => target.refId.endsWith(':render'))!
    await h.kernel.signals.targetSettled('clip', render.refId, 'succeeded')
    detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.jobs[0]).toMatchObject({ status: 'succeeded', summary: 'Rendered after 2 steps.' })
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(1)
  })

  test('a message closes open review and question cards without granting approval, rejection or an implicit choice', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ autonomy: 'step', mode: 'task' })
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'make an ad' } }] }, { calls: [{ name: 'ask_user', args: { question: 'Which city?', options: [{ id: 'a', label: 'Paris' }, { id: 'b', label: 'Rome' }] } }] }],
      { text: 'make an ad', messageId: firstMessageId })
    let gates = (await h.kernel.sessions.get('acct', session.id)).gates
    const review = gates.find(gate => gate.kind === 'review')!
    expect(review.status).toBe('open')
    const question = gates.find(gate => gate.kind === 'question')
    const { entries } = await h.segment(threadId, [{ text: 'Revising.' }], { text: 'Make the ending warmer.', messageId: 'msg_person' })
    gates = (await h.kernel.sessions.get('acct', session.id)).gates
    expect(gates.filter(gate => gate.status === 'open')).toEqual([])
    expect(gates.find(gate => gate.id === review.id)).toMatchObject({ status: 'superseded', resolution: { note: 'Make the ending warmer.', byMessage: true } })
    if (question) expect(gates.find(gate => gate.id === question.id)).toMatchObject({ status: 'superseded', resolution: { byMessage: true } })
    expect(h.stateText(entries)).not.toContain('did not accept')
    expect(h.stateText(entries)).not.toContain('accepted')
    await expect(h.kernel.gates.resolve('acct', 'user', session.id, review.id, { decision: 'pass' })).rejects.toMatchObject({ code: 'AGENT_GATE_SETTLED' })
  })

  test('a tool can read what the person said: their messages and their answers, as written', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ autonomy: 'step', mode: 'task' })
    await h.segment(threadId, [{ calls: [{ name: 'ask_user', args: { question: 'Which city?', options: [{ id: 'a', label: 'Paris' }, { id: 'b', label: 'Rome' }] } }] }],
      { text: 'make an ad', messageId: firstMessageId })
    const question = (await h.kernel.sessions.get('acct', session.id)).gates.find(gate => gate.kind === 'question')!
    await h.kernel.gates.resolve('acct', 'user', session.id, question.id, { decision: 'answer', optionId: 'b', text: 'by the river' })
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'make an ad', instruction: 'Rome at dusk.' } }] }])
    expect(h.state.personWords).toBe('make an ad\n\nRome\n\nby the river')
  })

  test('B06: a source quote proves provenance, not who interpreted it', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ mode: 'task' })
    const { advances, entries } = await h.segment(threadId, [
      { calls: [{ name: 'set_brief', args: { items: [
        { label: 'goal', value: 'An ad', quote: '“make an ad”' },
        { label: 'length', value: '75s', quote: 'keep it to 75 seconds' },
        { label: 'scene', value: 'one office' },
      ], assumptions: ['vertical'] } }] },
      { text: 'Brief written.' },
    ], { text: 'make an ad', messageId: firstMessageId })
    expect(advances[0]?.calls?.[0]?.summary).toContain('Shown as your interpretation, including values based on a quote: goal, length, scene.')
    expect((await h.repository.findSessionById(session.id))?.brief.items.map(item => item.from)).toEqual(['agent', 'agent', 'agent'])
    expect((await h.repository.findSessionById(session.id))?.brief.items[0]?.quoteSource).toEqual({ kind: 'message', id: firstMessageId })
    expect(h.stateText(entries)).toContain('goal: An ad — your reading of "“make an ad”"')
    expect(h.stateText(entries)).toContain('scene: one office — your reading')
    // The person's own edit of the brief is theirs, item by item.
    await h.kernel.sessions.update('acct', session.id, { brief: { items: [{ label: 'length', value: '127s' }], assumptions: [] } })
    expect((await h.repository.findSessionById(session.id))?.brief.items).toMatchObject([{ label: 'length', value: '127s', from: 'person', confirmedBy: { userId: expect.any(String) } }])
  })

  test('the state keeps what the person decided, beyond the visible history', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ autonomy: 'step', mode: 'task' })
    await h.segment(threadId, [{ calls: [{ name: 'ask_user', args: { question: 'Which length?', options: [{ id: 'a', label: '85 seconds' }, { id: 'b', label: '127 seconds' }] } }] }],
      { text: 'make an ad', messageId: firstMessageId })
    const question = (await h.kernel.sessions.get('acct', session.id)).gates.find(gate => gate.kind === 'question')!
    await h.kernel.gates.resolve('acct', 'user', session.id, question.id, { decision: 'answer', optionId: 'b', text: 'the full script' })
    const { entries } = await h.segment(threadId, [{ text: 'Going on.' }])
    expect(h.stateText(entries)).toContain('the person decided:\n  asked "Which length?" → 127 seconds — the full script')
  })

  test('finishing looks back over the brief once, then closes with what is unmet', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ mode: 'task' })
    const { advances } = await h.segment(threadId, [
      { calls: [{ name: 'set_brief', args: { items: [{ label: 'scenes', value: 'every scene of the reference', quote: 'make an ad' }], assumptions: [] } }] },
      { calls: [{ name: 'finish_work', args: { summary: 'Done.' } }] },
      { calls: [{ name: 'finish_work', args: { summary: 'Done, in one room.', unmet: ['Only one of the six scenes: the others were dropped.'] } }] },
    ], { text: 'make an ad', messageId: firstMessageId })
    // The look back is not a failure and does not end the segment.
    expect(advances[1]).toMatchObject({ continue: true })
    expect(advances[1]?.calls?.[0]).toMatchObject({ status: 'ok' })
    expect(advances[1]?.calls?.[0]?.summary).toContain('Not finished yet: before closing, look back over what was asked.')
    expect(advances[1]?.calls?.[0]?.summary).toContain('- scenes: every scene of the reference (your reading of "make an ad")')
    expect(advances[2]).toMatchObject({ continue: false, finalText: 'Done, in one room.' })
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.workStatus).toBe('completed')
    expect(detail.objective?.metrics).toMatchObject({ finishCheckCount: 1, toolFailureCount: 0 })
    const completed = (await h.repository.listItems(session.id, 0)).find(item => item.kind === 'notice' && item.payload.type === 'objective_completed')
    expect(completed?.payload).toMatchObject({ unmet: ['Only one of the six scenes: the others were dropped.'] })
  })

  test('a message sent while an approval or a choice-only question is open closes them undecided: nothing runs and the agent asks again if still needed', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ mode: 'task', autonomy: 'checkpoint', budgetCredits: 1_000 })
    h.state.script = 1
    await h.segment(threadId, [{ calls: [{ name: 'generate_clips', args: { count: 1 } }, { name: 'ask_user', args: { question: 'Which city?', allowCustom: false,
      options: [{ id: 'a', label: 'Paris' }, { id: 'b', label: 'Rome' }] } }] }], { text: 'make an ad', messageId: firstMessageId })
    const open = (await h.kernel.sessions.get('acct', session.id)).gates.filter(gate => gate.status === 'open')
    const approval = open.find(gate => gate.kind === 'approval')!
    expect(approval).toBeDefined()
    const question = open.find(gate => gate.kind === 'question')!
    expect(question.payload.allowCustom).toBe(false)
    await h.segment(threadId, [{ text: 'Changing the first clip.' }], { text: 'The first clip needs no reference image.', messageId: 'msg_person' })
    const gates = (await h.kernel.sessions.get('acct', session.id)).gates
    expect(gates.filter(gate => gate.status === 'open')).toEqual([])
    expect(gates.find(gate => gate.id === approval.id)).toMatchObject({ status: 'superseded', resolution: { note: 'The first clip needs no reference image.', byMessage: true } })
    expect(gates.find(gate => gate.id === question.id)).toMatchObject({ status: 'superseded', resolution: { byMessage: true } })
    expect(h.state.executed.filter(entry => entry.startsWith('generate_clips'))).toEqual([])
    await expect(h.kernel.gates.resolve('acct', 'user', session.id, approval.id, { decision: 'approve' })).rejects.toMatchObject({ code: 'AGENT_GATE_SETTLED' })
    const notices = (await h.repository.listItems(session.id, 0)).filter(item => item.kind === 'notice').map(item => String(item.payload.text))
    expect(notices.some(text => text.includes('A message is not an approval: the request is closed and nothing ran.'))).toBe(true)
    expect(notices.some(text => text.includes('the question is closed without a choice'))).toBe(true)
  })

  test('only a new long task needs a goal summary, and a stale summary cannot replace a correction', async () => {
    const open = async (size: number, workGoal?: string) => {
      const h = createHarness()
      const { session } = await h.kernel.sessions.create({ accountId: 'acct', userId: 'user' },
        { agentKey: 'demo', mode: 'task', ...(workGoal ? { workGoal } : {}) }, 'zh-Hans')
      const text = '文'.repeat(size)
      const opening = { threadId: session.threadId, runId: 'run', assistantMessageId: 'reply',
        trigger: { messageId: 'msg', role: 'user' as const, text, attachments: [] } }
      await h.kernel.turns.receive(opening, undefined as never)
      const turn = (await h.kernel.turns.open(opening))!
      return { h, session, turn, opening, text }
    }
    const short = await open(4000)
    expect(short.turn.goalSummary).toBeUndefined()
    expect((await short.h.repository.findSessionById(short.session.id))?.workGoal).toBe(short.text)
    const explicit = await open(4001, '手动填写的目标')
    expect(explicit.turn.goalSummary).toBeUndefined()
    const long = await open(4001)
    expect(long.turn.goalSummary?.text).toBe(long.text)
    expect(await long.turn.goalSummary!.save('改编成短剧')).toBe(true)
    const stored = (await long.h.repository.findSessionById(long.session.id))!
    expect(stored.workGoal).toBe('改编成短剧')
    expect((await long.h.repository.findObjective(stored.activeObjectiveId!))?.goal).toBe('改编成短剧')
    expect((await long.h.kernel.turns.open(long.opening))?.goalSummary).toBeUndefined()
    expect(await long.turn.goalSummary!.save('重复写入')).toBe(false)
    const revised = await open(4001)
    await revised.h.kernel.sessions.update('acct', revised.session.id, { workGoal: '保留原稿' })
    expect(await revised.turn.goalSummary!.save('错误目标')).toBe(false)
    expect((await revised.h.repository.findSessionById(revised.session.id))?.workGoal).toBe('保留原稿')
  })

  test('an inbox message closes the open review card without approving the artifact', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ autonomy: 'step', mode: 'task' })
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'make an ad' } }] }, { text: 'Please review.' }], { text: 'make an ad', messageId: firstMessageId })
    const review = (await h.kernel.sessions.get('acct', session.id)).gates.find(gate => gate.kind === 'review')!
    await h.kernel.turns.receive({ threadId, runId: 'run_inbox', assistantMessageId: 'assistant_inbox',
      trigger: { messageId: 'msg_inbox', role: 'user', text: '风格是否对？', attachments: [] } }, undefined as never)
    expect((await h.kernel.sessions.get('acct', session.id)).gates.find(gate => gate.id === review.id))
      .toMatchObject({ status: 'superseded', resolution: { note: '风格是否对？', byMessage: true } })
    expect((await h.repository.listItems(session.id, 0)).filter(item => item.kind === 'user').at(-1)?.payload.text).toBe('风格是否对？')
  })

  test('in a task, a reply to the person that announces work but calls nothing is reminded once; a continuation is not', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ mode: 'task' })
    await h.repository.updateSession(session.id, { plan: [{ id: 'clips', title: 'Generate the clips', status: 'pending' }] })
    const answered = await h.segment(threadId, [{ text: 'I will make the clips now.' }, { text: '' }], { text: 'make an ad', messageId: firstMessageId })
    expect(answered.advances[0]).toMatchObject({ continue: true, holdText: true })
    const reminders = () => h.repository.listItems(session.id, 0).then(items => items.filter(item => item.kind === 'notice' && item.payload.reason === 'idle_with_open_plan'))
    expect(await reminders()).toHaveLength(1)
    // A run of its own (no message from the person before it) is left to the end-of-turn progress check.
    await h.segment(threadId, [{ text: 'Still planning.' }])
    expect(await reminders()).toHaveLength(1)
  })

  test('a task\'s first turn is reminded even before there is a plan, and the reminder names the missing actions block', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ mode: 'task' })
    const answered = await h.segment(threadId, [{ text: 'I will analyse the reference first.' }, { text: '' }], { text: 'make an ad', messageId: firstMessageId })
    expect(answered.advances[0]).toMatchObject({ continue: true, holdText: true })
    const reminders = (await h.repository.listItems(session.id, 0)).filter(item => item.kind === 'notice' && item.payload.reason === 'idle_with_open_plan')
    expect(reminders).toHaveLength(1)
    expect(String(reminders[0]?.payload.text)).toContain('had no <actions> block, so nothing in it ran')
    expect(String(reminders[0]?.payload.text)).toContain('ask_user')
  })

  test('with native tools the reminder says no tool was called', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ mode: 'task' })
    await h.segment(threadId, [{ text: 'I will analyse the reference first.', native: true }, { text: '' }], { text: 'make an ad', messageId: firstMessageId })
    const reminder = (await h.repository.listItems(session.id, 0)).find(item => item.kind === 'notice' && item.payload.reason === 'idle_with_open_plan')
    expect(String(reminder?.payload.text)).toContain('This reply called no tool')
  })

  test('the person asking a stalled task to continue counts as their message: the run is reminded once', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ mode: 'task' })
    await h.segment(threadId, [{ text: 'Analysing.' }, { text: 'Analysing now.' }], { text: 'make an ad', messageId: firstMessageId })
    await h.segment(threadId, [{ text: 'Still analysing.' }])
    expect((await h.repository.findSessionById(session.id))?.workStatus).toBe('stalled')
    await h.kernel.sessions.update('acct', session.id, { resume: true })
    const resumed = await h.segment(threadId, [{ text: 'Analysing.' }, { calls: [{ name: 'read_demo' }] }, { text: 'Read.' }])
    expect(resumed.advances.map(advance => advance.continue)).toEqual([true, true, false])
    const items = await h.repository.listItems(session.id, 0)
    expect(items.filter(item => item.kind === 'notice' && item.payload.reason === 'person_resumed')).toHaveLength(1)
    expect(items.filter(item => item.kind === 'notice' && item.payload.reason === 'idle_with_open_plan')).toHaveLength(2)
  })

  test('a task in progress with nothing waiting expects a reply to act; waiting work or a pause does not', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ mode: 'task', autonomy: 'step' })
    const turn = await h.kernel.turns.open({ threadId, runId: 'run_expect', assistantMessageId: 'assistant_expect', locale: 'en',
      trigger: { messageId: firstMessageId, role: 'user', text: 'make an ad', attachments: [] } })
    const envelope = await turn!.expectsActions!('envelope')
    expect(envelope?.mustAct).toBe(true)
    expect(envelope?.request).toContain('has no <actions> block')
    expect(envelope?.request).toContain('<actions>[]</actions>')
    expect(envelope?.request).toContain('ask_user')
    const native = await turn!.expectsActions!('native')
    expect(native?.request).toContain('called no tool')
    expect(native?.request).not.toContain('<actions>')
    // A review the person has to give is something to wait for.
    await turn!.advance({ text: '', calls: [{ name: 'write_script', args: { request: 'make an ad' } }] })
    expect((await h.repository.listOpenGates(session.id)).length).toBeGreaterThan(0)
    expect(await turn!.expectsActions!('envelope')).toBeUndefined()
    await h.kernel.turns.settle({ threadId, runId: 'run_expect', status: 'succeeded' })

    const paused = createHarness()
    const other = await paused.start({ mode: 'task' })
    const pausedTurn = await paused.kernel.turns.open({ threadId: other.threadId, runId: 'run_paused', assistantMessageId: 'assistant_paused', locale: 'en' })
    await paused.repository.updateSession(other.session.id, { paused: true })
    expect(await pausedTurn!.expectsActions!('envelope')).toBeUndefined()
  })

  test('a conversation expects action only where the in-run reminder would ask, and never insists on it', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start()
    const trigger = { messageId: firstMessageId, role: 'user' as const, text: 'make an ad', attachments: [] }
    const plain = await h.kernel.turns.open({ threadId, runId: 'run_plain', assistantMessageId: 'assistant_plain', locale: 'en', trigger })
    expect(await plain!.expectsActions!('envelope')).toBeUndefined()
    await h.kernel.turns.settle({ threadId, runId: 'run_plain', status: 'succeeded' })
    await h.repository.updateSession(session.id, { plan: [{ id: 'clips', title: 'Generate the clips', status: 'pending' }] })
    const planned = await h.kernel.turns.open({ threadId, runId: 'run_planned', assistantMessageId: 'assistant_planned', locale: 'en', trigger: { ...trigger, messageId: 'msg_planned' } })
    const expected = await planned!.expectsActions!('envelope')
    expect(expected?.request).toContain('clips Generate the clips')
    expect(expected?.mustAct).toBe(false)
  })

  test('a completed step is one step with its calls; a declined one ends the run without a reminder', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start({ mode: 'task' })
    const completed = await h.segment(threadId, [{ text: 'Reading the workspace.', calls: [{ name: 'read_demo' }], completion: 'completed' }, { text: 'Read.', completion: 'declined' }],
      { text: 'make an ad', messageId: firstMessageId })
    expect(completed.advances.map(advance => advance.continue)).toEqual([true, false])
    const items = await h.repository.listItems(session.id, 0)
    expect(items.filter(item => item.kind === 'assistant').map(item => item.payload.completion)).toEqual(['completed', 'declined'])
    expect(items.filter(item => item.kind === 'notice' && item.payload.reason === 'idle_with_open_plan')).toHaveLength(0)
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(detail.objective?.metrics.envelopeCompletionCount).toBe(1)
  })

  test('the end-of-turn correction says when the reply had no actions block', async () => {
    const h = createHarness()
    const { threadId, session } = await h.start({ mode: 'task' })
    await h.segment(threadId, [{ text: 'I will continue.' }])
    const correction = (await h.repository.listItems(session.id, 0)).find(item => item.kind === 'notice' && item.payload.reason === 'no_progress')
    expect(String(correction?.payload.text)).toContain('made no tool changes. Your last reply had no <actions> block, so nothing in it ran.')
    const assistant = (await h.repository.listItems(session.id, 0)).find(item => item.kind === 'assistant')
    expect(assistant?.payload).toMatchObject({ calls: [], protocol: 'envelope' })
  })

  test('a guide key copied with stray brackets still loads its guide, and the tool lists the agent\'s guide names', async () => {
    const h = createHarness()
    const { threadId, session, firstMessageId } = await h.start()
    const { turn } = await h.segment(threadId, [{ calls: [{ name: 'load_guide', args: { key: 'ads}}' } }, { name: 'load_guide}}', args: { key: 'ads' } }] }, { text: 'Loaded.' }],
      { text: 'make an ad', messageId: firstMessageId })
    const results = (await h.repository.listItems(session.id, 0)).filter(item => item.kind === 'tool_result').map(item => item.payload)
    expect(results.map(result => result.status)).toEqual(['ok', 'ok'])
    expect(String(results[0]?.summary)).toContain('Guide ads (the key was written as "ads}}")')
    expect(results[1]?.name).toBe('load_guide')
    const spec = turn.tools.find(tool => tool.name === 'load_guide')!
    expect((spec.inputSchema.properties as Record<string, { enum?: string[] }>).key?.enum).toEqual(['ads'])
  })

  test('a standing approval can be withdrawn and the model is told', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    await h.segment(threadId, [
      { calls: [{ name: 'write_script', args: { request: 'make an ad' } }] },
      { calls: [{ name: 'generate_clips', args: { count: 2 } }] },
    ], { text: 'make an ad', messageId: firstMessageId })
    const session = (await h.repository.findSessionByThread(threadId))!
    const gate = (await h.kernel.sessions.get('acct', session.id)).gates.find(entry => entry.status === 'open')!
    await h.kernel.gates.resolve('acct', 'user', session.id, gate.id, { decision: 'approve', grant: true })
    expect((await h.kernel.sessions.get('acct', session.id)).granted).toEqual(['generate_clips'])
    const updated = await h.kernel.sessions.update('acct', session.id, { revokeGrants: ['generate_clips'] })
    expect(updated.granted).toEqual([])
    const notices = (await h.repository.listItems(session.id, 0)).filter(item => item.kind === 'notice').map(item => String(item.payload.text))
    expect(notices.some(text => text.includes('withdrew the standing approval for generate_clips'))).toBe(true)
  })

  test('declining reaches the model as a notice and nothing runs', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'x' } }] }, { calls: [{ name: 'generate_clips', args: { count: 3 } }] }], { text: 'make an ad', messageId: firstMessageId })
    const session = (await h.repository.findSessionByThread(threadId))!
    const gate = (await h.kernel.sessions.get('acct', session.id)).gates[0]!
    await h.kernel.gates.resolve('acct', 'user', session.id, gate.id, { decision: 'reject', note: 'only the first clip' })
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(1)
    const { entries } = await h.segment(threadId, [{ text: 'Then only one.' }])
    expect(entries.some(entry => entry.role === 'context' && entry.text.includes('declined generate_clips') && entry.text.includes('only the first clip'))).toBe(true)
    expect(h.state.executed.some(entry => entry.startsWith('generate_clips'))).toBe(false)
  })

  test('auto mode spends within its budget without asking and stops at the budget', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start({ autonomy: 'auto', budgetCredits: 100 })
    const { advances } = await h.segment(threadId, [
      { calls: [{ name: 'write_script', args: { request: 'x' } }] },
      { calls: [{ name: 'generate_clips', args: { count: 2 } }] },
      { text: 'unreached' },
    ], { text: 'make an ad', messageId: firstMessageId })
    expect(advances[1]?.calls?.[0]?.status).toBe('started')
    const session = (await h.repository.findSessionByThread(threadId))!
    // 80 reserved of 100: one more clip (40) no longer fits.
    const second = await h.segment(threadId, [{ calls: [{ name: 'generate_clips', args: { count: 1 } }] }])
    expect(second.advances[0]?.calls?.[0]?.status).toBe('awaiting_approval')
    const gate = (await h.kernel.sessions.get('acct', session.id)).gates.find(entry => entry.status === 'open')!
    expect(gate.payload.overBudgetBy).toBe(20)
    await h.kernel.gates.resolve('acct', 'user', session.id, gate.id, { decision: 'approve' })
    expect((await h.kernel.sessions.get('acct', session.id)).budget).toMatchObject({ limit: 120, reserved: 120 })
  })

  test('step mode opens a review after a draft, and a newer draft replaces the older review', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start({ autonomy: 'step' })
    const first = await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'x' } }] }, { text: 'Please review.' }], { text: 'make an ad', messageId: firstMessageId })
    expect(first.advances[0]?.calls?.[0]?.summary).toContain('The person now reviews script')
    const session = (await h.repository.findSessionByThread(threadId))!
    expect((await h.kernel.sessions.get('acct', session.id)).status).toBe('waiting_user')
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'shorter' } }] }, { text: 'Revised.' }], { text: 'shorter', messageId: 'msg_feedback' })
    const gates = (await h.kernel.sessions.get('acct', session.id)).gates
    // Feedback retires the previous card. Only the completed new version gets a new decision.
    expect(gates.map(gate => gate.status)).toEqual(['superseded', 'open'])
    await h.kernel.gates.resolve('acct', 'user', session.id, gates[1]!.id, { decision: 'pass' })
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(1)
  })

  test('an immediate review stops the segment before a second rewrite or reminder without a new decision', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start({ autonomy: 'step' })
    const { advances } = await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'x' } }] }, { calls: [{ name: 'write_script', args: { request: 'y' } }] }, { text: 'Please review.' }],
      { text: 'make an ad', messageId: firstMessageId })
    const session = (await h.repository.findSessionByThread(threadId))!
    expect(advances).toHaveLength(1)
    expect(advances[0]?.continue).toBe(false)
    expect(h.state.script).toBe(1)
    expect((await h.kernel.sessions.get('acct', session.id)).gates.map(gate => gate.status)).toEqual(['open'])
  })

  test('a question ends the turn and the answer comes back as a notice', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    const { advances } = await h.segment(threadId, [{ text: 'One thing first.', calls: [{ name: 'ask_user', args: { question: 'Commute or outdoor?', options: [{ id: 'a', label: 'Commute' }, { id: 'b', label: 'Outdoor' }] } }] }], { text: 'make an ad', messageId: firstMessageId })
    expect(advances[0]?.continue).toBe(false)
    const session = (await h.repository.findSessionByThread(threadId))!
    const gate = (await h.kernel.sessions.get('acct', session.id)).gates[0]!
    expect(gate.kind).toBe('question')
    await expect(h.kernel.gates.resolve('acct', 'user', session.id, gate.id, { decision: 'approve' })).rejects.toMatchObject({ code: 'AGENT_GATE_DECISION_INVALID' })
    await h.kernel.gates.resolve('acct', 'user', session.id, gate.id, { decision: 'answer', optionId: 'a' })
    const { entries } = await h.segment(threadId, [{ text: 'Commute it is.' }])
    expect(entries.some(entry => entry.role === 'context' && entry.text.includes('answered "Commute or outdoor?"') && entry.text.includes('Commute'))).toBe(true)
  })

  test('a segment that died after recording its calls finishes them once on retry', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    const session = (await h.repository.findSessionByThread(threadId))!
    // The step and one of its two results landed; the process died before the second.
    await h.repository.appendItems(session, [
      { kind: 'user', refId: firstMessageId, payload: { text: 'make an ad' } },
      { kind: 'assistant', refId: 'interrupted_step', payload: { text: '', offer: { stepId: 'interrupted_step',
        permissionRevision: session.permissionRevision, version: session.agentVersion, tools: [{ name: 'write_script', version: 1 }] },
        calls: [{ id: 'call_a', name: 'write_script', args: { request: 'x' } }, { id: 'call_b', name: 'read_demo', args: {} }] } },
      { kind: 'tool_result', refId: 'call_b', payload: { callId: 'call_b', name: 'read_demo', status: 'ok', summary: 'Read.' } },
    ])
    const { entries } = await h.segment(threadId, [{ text: 'Recovered.' }], { text: 'make an ad', messageId: firstMessageId })
    expect(h.state.executed).toEqual(['write_script:call_a'])
    const tool = entries.find(entry => entry.role === 'tool')
    expect(tool?.role === 'tool' && tool.results.map(result => result.id).sort()).toEqual(['call_a', 'call_b'])
  })

  test('a wake that arrives during a segment is delivered when the segment ends', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start({ autonomy: 'auto', budgetCredits: 1_000 })
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'x' } }] }, { calls: [{ name: 'generate_clips', args: { count: 1 } }] }], { text: 'make an ad', messageId: firstMessageId })
    const session = (await h.repository.findSessionByThread(threadId))!
    const job = (await h.kernel.sessions.get('acct', session.id)).jobs[0]!
    const [target] = await h.repository.listTargets(job.id)
    // The person writes; while that segment runs, the job ends.
    const turn = await h.kernel.turns.open({ threadId, runId: 'run_live', assistantMessageId: 'assistant_live', trigger: { messageId: 'msg_live', role: 'user', text: 'how is it going?', attachments: [] } })
    await h.kernel.signals.targetSettled('clip', target!.refId, 'succeeded')
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(0)
    expect((await h.repository.findSessionById(session.id))?.wakePending).toBe(true)
    await turn!.advance({ text: 'Still working.', calls: [] })
    await h.kernel.turns.settle({ threadId, runId: 'run_live', status: 'succeeded' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(1)
  })

  test('an unreadable actions block is told to the model and nothing runs', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    const { advances, entries } = await h.segment(threadId, [{ text: 'Doing it.', problem: 'not valid JSON' }, { text: 'Sorry.' }], { text: 'make an ad', messageId: firstMessageId })
    expect(advances[0]?.continue).toBe(true)
    expect(entries.some(entry => entry.role === 'context' && entry.text.includes('could not be read'))).toBe(true)
  })

  test('the model of a session can be changed and cleared; the next message answers with the choice', async () => {
    const h = createHarness()
    const created = await h.kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo', model: 'model-a', message: { parts: [{ type: 'text', text: 'make an ad' }] } }, 'en')
    const id = created.session.id
    expect(created.session.model).toBe('model-a')
    // The same model again is not a change.
    await h.kernel.sessions.update('acct', id, { model: 'model-a' })
    expect(h.chosenModels).toEqual([])
    expect((await h.kernel.sessions.update('acct', id, { model: 'model-b' })).model).toBe('model-b')
    await h.kernel.sessions.send('acct', id, { parts: [{ type: 'text', text: 'again' }] }, 'en')
    // A model the person cannot use is refused and the session keeps what it had.
    await expect(h.kernel.sessions.update('acct', id, { model: 'not-offered' })).rejects.toThrow('MODEL_NOT_SELECTABLE')
    expect((await h.kernel.sessions.get('acct', id)).model).toBe('model-b')
    // Cleared: the session follows the account default, so segments carry no model of their own.
    expect((await h.kernel.sessions.update('acct', id, { model: null })).model).toBeUndefined()
    await h.kernel.sessions.send('acct', id, { parts: [{ type: 'text', text: 'and again' }] }, 'en')
    expect(h.chosenModels).toEqual(['model-b', null])
    expect(h.turnModels).toEqual(['model-a', 'model-b', undefined])
  })

  test('pausing blocks new work, resuming wakes the session, and stopping can cancel background work', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start({ autonomy: 'auto', budgetCredits: 1_000 })
    await h.segment(threadId, [{ calls: [{ name: 'write_script', args: { request: 'x' } }] }, { calls: [{ name: 'generate_clips', args: { count: 2 } }] }], { text: 'make an ad', messageId: firstMessageId })
    const session = (await h.repository.findSessionByThread(threadId))!
    await h.kernel.sessions.update('acct', session.id, { paused: true })
    expect((await h.kernel.sessions.get('acct', session.id)).status).toBe('paused')
    await h.kernel.sessions.update('acct', session.id, { paused: false })
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(1)
    const stopped = await h.kernel.sessions.stop('acct', session.id, { cancelJobs: true })
    expect(stopped.jobs[0]?.status).toBe('cancelled')
    expect(stopped.budget.reserved).toBe(0)
    expect(h.state.cancelled).toHaveLength(2)
  })

  test('kernel tools: guides load on demand and materials are read by range', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    const { advances, entries } = await h.segment(threadId, [
      { calls: [{ name: 'load_guide', args: { key: 'ads' } }, { name: 'read_material', args: { handle: 'm1:0', offset: 2, limit: 3 } }, { name: 'load_guide', args: { key: 'nope' } }] },
      { text: 'ok' },
    ], { text: 'make an ad', messageId: firstMessageId })
    expect(advances[0]?.calls?.map(call => call.status)).toEqual(['ok', 'ok', 'error'])
    const tool = entries.find(entry => entry.role === 'tool')
    const outputs = tool?.role === 'tool' ? tool.results.map(result => JSON.stringify(result.output)) : []
    expect(outputs[0]).toContain('An ad opens with the hook.')
    expect(outputs[1]).toContain('"text":"cde"')
    expect(outputs[2]).toContain('Available: ads')
  })

  test('a handoff keeps original history readable and fences late saves', async () => {
    const h = createHarness(() => {}, { contextTokenBudget: 4_000 })
    const { session, threadId, firstMessageId } = await h.start({ mode: 'task' })
    const turn = (await h.kernel.turns.open({ threadId, runId: 'handoff-run', assistantMessageId: 'assistant',
      trigger: { role: 'user', messageId: firstMessageId, text: 'Preserve the original source and do not reset the database.', attachments: [] } }))!
    const current = (await h.repository.findSessionById(session.id))!
    for (let index = 0; index < 12; index += 1) await h.repository.appendItems(current, [
      { kind: 'assistant', runId: 'prior-run', payload: { text: '', calls: [{ id: `read-${index}`, name: 'read_demo', args: {} }] } },
      { kind: 'tool_result', runId: 'prior-run', refId: `read-${index}`, payload: { callId: `read-${index}`, name: 'read_demo',
        status: 'ok', summary: `Evidence ${index}`, data: { text: 'Context '.repeat(150) } } },
    ])
    const compact = (await turn.compaction!())!
    expect(compact.source).toContain('do not reset the database')
    expect(await compact.save('Keep the original source. Never reset the database. Prior reads found evidence; continue verifying current facts.')).toBe(true)
    expect((await turn.entries()).some(entry => entry.role === 'user' && entry.text.includes('do not reset the database'))).toBe(true)
    const persisted = (await h.repository.findSessionById(session.id))!
    expect(persisted.summaryThroughSeq).toBe(compact.throughSeq)
    expect((await turn.entries()).filter(entry => entry.role === 'context' && entry.text.includes('<summary>'))).toHaveLength(1)
    const reread = await turn.advance({ text: '', calls: [{ name: 'read_session_history', args: { afterSeq: 0, limit: 1 } }] })
    expect(reread.calls?.[0]?.status).toBe('ok')
    const history = (await h.repository.listItems(session.id, 0)).find(item => item.kind === 'tool_result' && item.payload.name === 'read_session_history')!
    expect(JSON.stringify(history.payload.data)).toContain('do not reset the database')
    // A correction fences a summary generated for the previous scope and preserves its cursor.
    await h.repository.ensureObjective({ sessionId: session.id, accountId: 'acct', goal: 'A corrected objective' })
    expect(await compact.save('Late stale summary.')).toBe(false)
    expect((await h.repository.findSessionById(session.id))?.summary).toBe(persisted.summary)
    expect((await h.repository.findSessionById(session.id))?.summaryThroughSeq).toBe(persisted.summaryThroughSeq)
  })

  test('a result too long for the working log is kept whole and read back page by page', async () => {
    const h = createHarness()
    const { session, threadId, firstMessageId } = await h.start({ mode: 'task' })
    const turn = (await h.kernel.turns.open({ threadId, runId: 'long-result', assistantMessageId: 'assistant',
      trigger: { role: 'user', messageId: firstMessageId, text: 'Read everything.', attachments: [] } }))!
    h.state.readText = Array.from({ length: 3_000 }, (_, index) => `第${index}段：观察到的画面事实。`).join('\n\n')
    const read = await turn.advance({ text: '', calls: [{ id: 'big-read', name: 'read_demo', args: {} }] })
    const source = read.calls![0]!.id
    const kept = (await h.repository.listItems(session.id, 0)).find(item => item.kind === 'tool_result' && item.refId === source)!
    expect(kept.payload.full).toMatchObject({ callId: source })
    expect(JSON.stringify(kept.payload.data).length).toBeLessThan(26_000)
    // The kept part ends at a paragraph and keeps the structure; never a cut string of escaped JSON.
    expect((kept.payload.data as { text: string }).text).toMatch(/画面事实。…\[\d+ more characters\]$/)
    const entries = await turn.entries({ budget: 6_000 })
    expect(JSON.stringify(entries)).toContain(`read_result callId=${source}`)
    let offset: number | undefined = 0, text = '', pages = 0
    while (offset !== undefined && pages < 40) {
      const next = await turn.advance({ text: '', calls: [{ id: `page-${pages}`, name: 'read_result', args: { callId: source, offset } }] })
      const callId = next.calls![0]!.id
      const page = (await h.repository.listItems(session.id, 0)).find(item => item.kind === 'tool_result' && item.refId === callId)!
      expect(page.payload.status).toBe('ok')
      text += String(page.payload.summary).replace(/^Characters [^\n]*\n\n/, '')
      offset = (page.payload.data as { nextOffset?: number }).nextOffset
      pages += 1
    }
    expect(offset).toBeUndefined()
    expect(text).toContain('第0段：观察到的画面事实。')
    expect(text).toContain('第2999段：观察到的画面事实。')
    const missing = await turn.advance({ text: '', calls: [{ id: 'missing', name: 'read_result', args: { callId: 'no-such-call' } }] })
    expect(missing.calls?.[0]?.status).toBe('error')
  })

  test('a long session reads bounded context while retaining the latest user request and original history', async () => {
    const h = createHarness()
    const { session, threadId, firstMessageId } = await h.start({ mode: 'task' })
    const turn = (await h.kernel.turns.open({ threadId, runId: 'window-run', assistantMessageId: 'assistant',
      trigger: { role: 'user', messageId: firstMessageId, text: 'Do not switch models.', attachments: [] } }))!
    const current = (await h.repository.findSessionById(session.id))!
    await h.repository.appendItems(current, Array.from({ length: 700 }, (_, index) => ({
      kind: 'notice' as const, payload: { text: `Historical fact ${index}.` },
    })))
    const entries = await turn.entries({ budget: 1600 })
    expect(entries.some(entry => entry.role === 'user' && entry.text === 'Do not switch models.')).toBe(true)
    expect(JSON.stringify(entries)).toContain('Historical fact 699')
    expect(JSON.stringify(entries)).toContain('read_session_history afterSeq=')
    expect(estimateTokens(entries)).toBeLessThanOrEqual(1600)
    const compact = await turn.compaction!({ budget: 1600 })
    expect(compact?.source).toContain('Do not switch models.')
    expect((await h.repository.listItems(session.id, 0)).length).toBeGreaterThan(700)
  })

  test('an unknown tool and bad arguments are facts for the model, not failures of the segment', async () => {
    const h = createHarness()
    const { threadId, firstMessageId } = await h.start()
    const { advances } = await h.segment(threadId, [{ calls: [{ name: 'make_magic' }, { name: 'generate_clips', args: { count: 'many' } }] }], { text: 'make an ad', messageId: firstMessageId })
    expect(advances[0]?.calls?.map(call => call.status)).toEqual(['error', 'error'])
    expect(advances[0]?.calls?.[0]?.summary).toContain('No tool named make_magic')
    expect(advances[0]?.calls?.[1]?.summary).toContain('count')
  })

  test('stale tool intents are reconciled by a capability before becoming unknown', async () => {
    const h = createHarness()
    const { session } = await h.start({ mode: 'task' })
    const durable = await h.repository.findSessionById(session.id)
    const objective = durable?.activeObjectiveId ? await h.repository.findObjective(durable.activeObjectiveId) : undefined
    await h.repository.recordToolIntent({ id: 'tool_old', sessionId: session.id, ...(objective ? { objectiveId: objective.id } : {}), objectiveRevision: objective?.revision ?? 1,
      callId: 'old-call', name: 'read_demo', args: {}, argsHash: 'hash', idempotencyKey: `${session.id}:old-call`, timestamp: '2026-01-01T00:00:00.000Z' })
    await h.kernel.maintenance.advance()
    const call = await h.repository.findToolCall(session.id, 'old-call')
    expect(call?.status).toBe('succeeded')
    expect(call?.receipt).toEqual({ provider: 'demo', state: 'already_done' })
    expect((await h.repository.listItems(session.id, 0)).some(item => String(item.payload.text).startsWith(`Tool call read_demo (old-call) was reconciled from the downstream provider without being submitted again.`))).toBe(true)
  })

  test('receipt recovery keeps equal model call ids in different sessions as separate jobs', async () => {
    const h = createHarness(() => {})
    const first = await h.start({ mode: 'task' }), second = await h.start({ mode: 'task' })
    const tool = h.pack.tools.find(candidate => candidate.name === 'write_script')!
    tool.reconcile = async context => ({ status: 'succeeded', result: { status: 'started', summary: 'Recovered receipt.',
      job: { title: 'Recovered work', targets: [{ kind: 'clip', refId: context.idempotencyKey }] } } })
    for (const [index, { session }] of [first, second].entries()) {
      await h.repository.recordToolIntent({ id: `ledger-${index}`, sessionId: session.id, objectiveRevision: 1,
        callId: 'same-model-call', name: 'write_script', args: {}, argsHash: 'same-args',
        idempotencyKey: `${session.id}:same-model-call`, timestamp: '2025-01-01T00:00:00.000Z' })
    }
    await h.kernel.maintenance.advance()
    expect([...h.repository.jobs.values()]).toHaveLength(2)
    expect([...h.repository.jobs.values()].map(job => job.sessionId).sort()).toEqual([first.session.id, second.session.id].sort())
    expect((await h.repository.findToolCall(first.session.id, 'same-model-call'))?.status).toBe('succeeded')
    expect((await h.repository.findToolCall(second.session.id, 'same-model-call'))?.status).toBe('succeeded')
  })

  test('an ambiguous tool result stops the batch and waits durably without a no-progress correction', async () => {
    const h = createHarness(() => {})
    const { session, threadId } = await h.start({ mode: 'task', autonomy: 'auto', budgetCredits: 100 })
    h.pack.tools.find(tool => tool.name === 'write_script')!.execute = async () => { throw new Error('provider accepted but connection closed') }
    const { advances } = await h.segment(threadId, [{ calls: [
      { name: 'read_demo' }, { name: 'write_script', args: { request: 'Draft' } }, { name: 'read_demo' },
    ] }])
    expect(advances[0]).toMatchObject({ continue: false })
    expect(advances[0]?.calls?.map(call => call.status)).toEqual(['ok', 'unknown_outcome'])
    expect(await h.repository.findSessionById(session.id)).toMatchObject({ workStatus: 'reconciling', noProgressCount: 0, wakePending: false })
    const detail = await h.kernel.sessions.get('acct', session.id)
    expect(AgentSessionResponseSchema.parse({ session: detail }).session.objective).toMatchObject({
      status: 'reconciling', stopReason: 'unknown_outcome_reconciliation',
      waitingFor: { unknownOutcomes: [{ tool: 'write_script' }] },
      metrics: { noProgressCorrectionCount: 0, stalledCount: 0 },
    })
    expect(h.queued.filter(item => item.kind === 'notice')).toHaveLength(0)
    // Explicit resume cannot bypass an unresolved provider side effect.
    expect((await h.kernel.sessions.update('acct', session.id, { resume: true })).workStatus).toBe('reconciling')
    expect(h.queued.filter(item => item.kind === 'notice')).toHaveLength(0)
  })

  test('a person can reconcile one unknown side effect exactly once and settle its reserved budget', async () => {
    const h = createHarness(() => {})
    const { session, threadId } = await h.start({ mode: 'task', autonomy: 'auto', budgetCredits: 100 })
    h.state.script = 1
    h.pack.tools.find(tool => tool.name === 'generate_clips')!.execute = async () => { throw new Error('provider accepted but connection closed') }
    await h.segment(threadId, [{ calls: [{ name: 'generate_clips', args: { count: 1 } }] }])
    const [call] = await h.repository.listUnknownToolCalls(session.id)
    expect(call).toBeDefined()
    expect((await h.kernel.sessions.get('acct', session.id)).budget).toMatchObject({ reserved: 40, spent: 0 })

    const resolutions = await Promise.allSettled([
      h.kernel.sessions.reconcileUnknown('acct', 'user', session.id, call!.callId, { outcome: 'succeeded', note: 'Provider dashboard confirms it completed.' }),
      h.kernel.sessions.reconcileUnknown('acct', 'user', session.id, call!.callId, { outcome: 'succeeded', note: 'Provider dashboard confirms it completed.' }),
    ])
    expect(resolutions.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(resolutions.filter(result => result.status === 'rejected')).toMatchObject([{ reason: { status: 409, code: 'AGENT_UNKNOWN_OUTCOME_SETTLED' } }])

    expect(await h.repository.findToolCall(session.id, call!.callId)).toMatchObject({
      status: 'succeeded', receipt: { source: 'person_confirmation', outcome: 'succeeded', note: 'Provider dashboard confirms it completed.' },
    })
    expect((await h.kernel.sessions.get('acct', session.id)).budget).toMatchObject({ reserved: 0, spent: 40 })
    expect((await h.repository.listItems(session.id, 0)).filter(item => item.kind === 'tool_result' && item.refId === call!.callId)).toHaveLength(1)
    expect([...h.repository.outbox.values()].filter(event => event.kind === 'session.wake' && event.eventKey.includes(`reconciled:${call!.id}`))).toHaveLength(1)
    expect((await h.repository.listItems(session.id, 0)).find(item => item.kind === 'notice' && item.refId === `tool-reconciled:${call!.callId}`)?.payload.text)
      .toContain('"manuallyReconciled":true')
    await expect(h.kernel.sessions.reconcileUnknown('acct', 'user', session.id, call!.callId, { outcome: 'succeeded', note: 'Duplicate confirmation.' }))
      .rejects.toMatchObject({ status: 409, code: 'AGENT_UNKNOWN_OUTCOME_SETTLED' })
  })

  test('confirming an unknown side effect did not execute releases its reservation and records a tool error', async () => {
    const h = createHarness(() => {})
    const { session, threadId } = await h.start({ mode: 'task', autonomy: 'auto', budgetCredits: 100 })
    h.state.script = 1
    h.pack.tools.find(tool => tool.name === 'generate_clips')!.execute = async () => { throw new Error('provider accepted but connection closed') }
    await h.segment(threadId, [{ calls: [{ name: 'generate_clips', args: { count: 1 } }] }])
    const [call] = await h.repository.listUnknownToolCalls(session.id)
    expect(call).toBeDefined()

    await expect(h.kernel.sessions.reconcileUnknown('another-account', 'someone-else', session.id, call!.callId, {
      outcome: 'not_executed', note: 'Checked provider history; no job exists.',
    })).rejects.toMatchObject({ status: 404, code: 'AGENT_SESSION_NOT_FOUND' })
    await h.kernel.sessions.reconcileUnknown('acct', 'user', session.id, call!.callId, {
      outcome: 'not_executed', note: 'Checked provider history; no job exists.',
    })

    expect(await h.repository.findToolCall(session.id, call!.callId)).toMatchObject({
      status: 'failed', receipt: { source: 'person_confirmation', outcome: 'not_executed' }, errorCode: 'person_confirmed_not_executed',
    })
    expect((await h.kernel.sessions.get('acct', session.id)).budget).toMatchObject({ reserved: 0, spent: 0 })
    expect((await h.repository.listItems(session.id, 0)).find(item => item.kind === 'notice' && item.refId === `tool-reconciled:${call!.callId}`)?.payload.text)
      .toContain('"outcome":"not_executed"')
  })

  test('the HTTP reconciliation route checks standing before resuming and keeps unknowns private', async () => {
    const h = createHarness(() => {})
    const { session, threadId } = await h.start({ mode: 'task', autonomy: 'auto', budgetCredits: 100 })
    h.state.script = 1
    h.pack.tools.find(tool => tool.name === 'generate_clips')!.execute = async () => { throw new Error('provider accepted but connection closed') }
    await h.segment(threadId, [{ calls: [{ name: 'generate_clips', args: { count: 1 } }] }])
    const [call] = await h.repository.listUnknownToolCalls(session.id)
    expect(call).toBeDefined()
    let accountId = 'acct', blocked = true
    const routes = createAgentKernelRoutes({ accounts: new AccountsService(new FakeAccountsRepository()), kernel: h.kernel,
      operationGuard: { assertActorAllowed: async () => { if (accountId === 'acct' && blocked) throw new HttpError(403, 'ACCOUNT_BLOCKED', 'Blocked') } } })
    const app = new Hono<{ Variables: { 'mina.auth.actor': AuthActor } }>().use('*', async (c, next) => {
      c.set('mina.auth.actor', { accountId, userId: 'user', role: 'user' })
      await next()
    }).route('/agents', routes)
    app.onError((error, c) => c.json({ error: error.message }, error instanceof HttpError ? error.status : 500))
    const path = `/agents/sessions/${session.id}/unknown-calls/${call!.callId}/resolve`
    const request = (input: unknown) => app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })

    expect((await request({ outcome: 'succeeded', note: 'The provider confirms completion.' })).status).toBe(403)
    expect((await request({ outcome: 'not_executed', note: 'The provider has no matching job.' })).status).toBe(403)
    expect((await h.repository.findToolCall(session.id, call!.callId))?.status).toBe('unknown_outcome')
    expect([...h.repository.outbox.values()].filter(event => event.kind === 'session.wake' && event.sessionId === session.id)).toHaveLength(0)
    accountId = 'other-account'
    expect((await request({ outcome: 'not_executed', note: 'No provider job exists.' })).status).toBe(404)
    expect((await h.repository.findToolCall(session.id, call!.callId))?.status).toBe('unknown_outcome')
    accountId = 'acct'
    blocked = false
    expect((await request({ outcome: 'not_executed', note: 'No provider job exists.' })).status).toBe(200)
    expect((await h.repository.findToolCall(session.id, call!.callId))?.status).toBe('failed')
    expect([...h.repository.outbox.values()].filter(event => event.kind === 'session.wake' && event.sessionId === session.id)).toHaveLength(1)
  })

  test('all unknown results must reconcile before resuming, and a late receipt respects pause', async () => {
    const h = createHarness(() => {})
    const { session } = await h.start({ mode: 'task' })
    const objective = (await h.repository.findOpenObjective(session.id))!
    const staleAt = '2026-01-01T00:00:00.000Z'
    const timestamp = new Date().toISOString()
    for (const callId of ['unknown-1', 'unknown-2']) {
      await h.repository.recordToolIntent({ id: callId, sessionId: session.id, objectiveId: objective.id, objectiveRevision: 1,
        callId, name: 'write_script', args: {}, argsHash: callId, idempotencyKey: `${session.id}:${callId}`, timestamp: staleAt })
      await h.repository.markToolCallUnknown(session.id, callId, { timestamp, intentStaleBefore: timestamp })
    }
    await h.repository.settleToolCall(session.id, 'unknown-1', { expectedStatus: 'unknown_outcome', status: 'succeeded', timestamp, result: { status: 'ok', summary: 'Draft recovered.' } })
    expect((await h.repository.findOpenObjective(session.id))?.status).toBe('reconciling')
    expect([...h.repository.outbox.values()].filter(event => event.kind === 'session.wake')).toHaveLength(0)
    await h.kernel.sessions.stop('acct', session.id, { cancelJobs: false })
    await h.repository.settleToolCall(session.id, 'unknown-2', { expectedStatus: 'unknown_outcome', status: 'failed', timestamp })
    expect((await h.kernel.sessions.get('acct', session.id)).workStatus).toBe('paused')
    expect([...h.repository.outbox.values()].filter(event => event.kind === 'session.wake')).toHaveLength(0)
    expect((await h.repository.listItems(session.id, 0)).some(item => String(item.payload.text).includes('Draft recovered.'))).toBe(true)
  })

  test('running tool calls remain leased while active, renew their lease, and fence late settlement after expiry', async () => {
    const h = createHarness()
    const { session } = await h.start({ mode: 'task' })
    const now = Date.now()
    const timestamp = (at: number) => new Date(at).toISOString()
    await h.repository.recordToolIntent({ id: 'leased-tool', sessionId: session.id, objectiveRevision: 1, callId: 'leased-call', name: 'read_demo', args: {},
      argsHash: 'lease-hash', idempotencyKey: `${session.id}:leased-call`, timestamp: timestamp(now - 10 * 60_000) })
    const workerId = 'worker-lease-test'
    const started = await h.repository.startToolCall(session.id, 'leased-call', { workerId, timestamp: timestamp(now), leaseMs: 120_000 })
    expect(started?.claimed).toBe(true)
    expect(await h.repository.listStaleToolCalls(timestamp(now), timestamp(now - 120_000), 20)).toEqual([])

    expect(await h.repository.renewToolCallLease(session.id, 'leased-call', { workerId, timestamp: timestamp(now + 60_000), leaseMs: 120_000 })).toBe(true)
    const expiredAt = now + 181_000
    const stale = await h.repository.listStaleToolCalls(timestamp(expiredAt), timestamp(expiredAt - 120_000), 20)
    expect(stale.map(call => call.callId)).toEqual(['leased-call'])
    const fenced = await h.repository.markToolCallUnknown(session.id, 'leased-call', { timestamp: timestamp(expiredAt), intentStaleBefore: timestamp(expiredAt - 120_000) })
    expect(fenced?.status).toBe('unknown_outcome')
    expect(await h.repository.settleToolCall(session.id, 'leased-call', { workerId, status: 'succeeded', timestamp: timestamp(expiredAt + 1_000), result: { status: 'ok' } })).toBeUndefined()
    expect((await h.repository.findToolCall(session.id, 'leased-call'))?.status).toBe('unknown_outcome')
  })

  test('rebinds an orphaned wake to the authoritative chat run and settles its terminal result', async () => {
    const h = createHarness()
    const { session } = await h.start()
    const clientMessageId = `${session.id}:wake:orphan`
    const snapshot = { runId: 'chat:orphan', messageId: 'assistant:orphan', status: 'queued' as const }
    h.runSnapshots.set(clientMessageId, snapshot); h.runSnapshots.set(snapshot.runId, snapshot)
    await h.repository.updateSession(session.id, {
      activeRun: { runId: 'pending:orphan', messageId: '', clientMessageId, claimedAt: '2025-01-01T00:00:00.000Z' },
      checkAt: '2025-01-01T00:00:00.000Z', status: 'running',
    })
    await h.kernel.maintenance.advance()
    expect((await h.repository.findSessionById(session.id))?.activeRun?.runId).toBe(snapshot.runId)

    const terminal = { ...snapshot, status: 'succeeded' as const }
    h.runSnapshots.set(clientMessageId, terminal); h.runSnapshots.set(snapshot.runId, terminal)
    await h.repository.updateSession(session.id, { checkAt: '2025-01-01T00:00:00.000Z' })
    await h.kernel.maintenance.advance()
    expect((await h.repository.findSessionById(session.id))?.activeRun).toBeUndefined()
  })

  test('a lost objective continuation is persisted once before callbacks and recovered by maintenance', async () => {
    const h = createHarness(() => {})
    const { session } = await h.start({ mode: 'task' })
    await h.repository.updateSession(session.id, { workStatus: 'working', lastActivityAt: '2025-01-01T00:00:00.000Z' })
    expect(await h.kernel.wake.recoverObjective(session.id)).toBe(true)
    expect(await h.kernel.wake.recoverObjective(session.id)).toBe(false)
    expect([...h.repository.outbox.values()].filter(event => event.kind === 'session.wake')).toHaveLength(1)
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(0)
    await h.kernel.maintenance.advance()
    expect(h.queued.filter(entry => entry.kind === 'notice')).toHaveLength(1)
    expect((await h.repository.findSessionById(session.id))?.activeRun).toBeDefined()
  })

  test('objective recovery respects pending user input, paused work, open gates, jobs and unsettled calls', async () => {
    for (const condition of ['pending', 'paused', 'gate', 'job', 'call', 'idle'] as const) {
      const h = createHarness(() => {})
      const { session } = await h.start({ mode: 'task' })
      await h.repository.updateSession(session.id, { workStatus: 'working', lastActivityAt: '2025-01-01T00:00:00.000Z' })
      if (condition === 'pending') await h.repository.updateSession(session.id, { pendingUserTurn: {
        runId: 'queued-user', messageId: 'user', assistantMessageId: 'assistant', submittedAt: '2025-01-01T00:00:00.000Z',
      } })
      if (condition === 'paused') await h.repository.updateSession(session.id, { paused: true })
      if (condition === 'idle') await h.repository.updateSession(session.id, { workStatus: 'idle' })
      if (condition === 'gate') h.repository.gates.set('open', { id: 'open', sessionId: session.id, accountId: 'acct', kind: 'question',
        status: 'open', payload: { title: 'Need an answer' }, createdAt: '2025-01-01T00:00:00.000Z' })
      if (condition === 'job') await h.repository.insertJob({ id: 'job', sessionId: session.id, accountId: 'acct', callId: 'call',
        pack: 'demo', tool: 'generate_clips', args: {}, title: 'Running clip', totalTargets: 1, estimateCredits: 1 }, [{ kind: 'clip', refId: 'clip' }])
      if (condition === 'call') await h.repository.recordToolIntent({ id: 'call', sessionId: session.id, objectiveRevision: 1, callId: 'call',
        name: 'write_script', args: {}, argsHash: 'call', idempotencyKey: 'call', timestamp: new Date().toISOString() })
      expect(await h.kernel.wake.recoverObjective(session.id)).toBe(false)
      expect(await h.repository.listSessionsNeedingObjectiveRecovery(new Date().toISOString(), 20)).toHaveLength(0)
      expect(h.repository.outbox.size).toBe(0)
    }
  })

  test('failed cancellation retains the interrupted run for another recovery pass', async () => {
    const h = createHarness(() => {})
    const { session } = await h.start()
    const run = { runId: 'interrupted', messageId: 'old-assistant', status: 'running' as const }
    h.runSnapshots.set(run.runId, run)
    await h.repository.updateSession(session.id, { activeRun: { ...run, interruptedBy: 'new-user' }, checkAt: '2025-01-01T00:00:00.000Z' })
    // The runner's cancel closure records success; make that recording fail once.
    const push = h.cancelled.push.bind(h.cancelled)
    h.cancelled.push = () => { throw new Error('Temporary cancellation outage') }
    await h.kernel.maintenance.advance()
    expect((await h.repository.findSessionById(session.id))?.activeRun?.runId).toBe(run.runId)
    h.cancelled.push = push
    await h.repository.updateSession(session.id, { checkAt: '2025-01-01T00:00:00.000Z' })
    await h.kernel.maintenance.advance()
    expect(h.cancelled).toEqual(['old-assistant'])
    expect((await h.repository.findSessionById(session.id))?.activeRun).toBeUndefined()
  })

  test('a queued user run failing or being cancelled before opening leaves an explicit stop reason', async () => {
    for (const status of ['failed', 'cancelled'] as const) {
      const h = createHarness(() => {})
      const { session, threadId } = await h.start({ mode: 'task' })
      const objective = (await h.repository.findOpenObjective(session.id))!
      await h.repository.updateSession(session.id, { workStatus: 'working', pendingUserTurn: {
        runId: 'never-opened', messageId: 'user', assistantMessageId: 'assistant', submittedAt: '2025-01-01T00:00:00.000Z',
        objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision,
      }, checkAt: '2025-01-01T00:00:00.000Z' })
      h.runSnapshots.set('never-opened', { runId: 'never-opened', messageId: 'assistant', status, ...(status === 'failed' ? { errorCode: 'AI_NOT_CONFIGURED' } : {}) })
      await h.kernel.maintenance.advance()
      const current = (await h.repository.findSessionById(session.id))!
      expect(current.pendingUserTurn).toBeUndefined()
      expect(current.activeRun).toBeUndefined()
      expect(current.wakePending).toBe(false)
      expect(current.workStatus).toBe(status === 'failed' ? 'failed' : 'paused')
      expect(current.workStopReason).toBe(status === 'failed' ? 'AI_NOT_CONFIGURED' : 'user_cancelled')
      expect((await h.repository.findObjective(objective.id))?.stopReason).toBe(current.workStopReason)
      await h.kernel.turns.settle({ threadId, runId: 'never-opened', status })
      expect((await h.repository.findSessionById(session.id))?.workStopReason).toBe(current.workStopReason)
      expect(h.queued.filter(item => item.kind === 'notice')).toHaveLength(0)
    }
  })

  test('retries an orphaned pending wake with the original idempotency key', async () => {
    const h = createHarness()
    const { session } = await h.start()
    const clientMessageId = `${session.id}:wake:retry-me`
    await h.repository.updateSession(session.id, {
      activeRun: { runId: 'pending:retry-me', messageId: '', clientMessageId, claimedAt: '2025-01-01T00:00:00.000Z',
        wake: { cards: [{ kind: 'artifact', id: 'artifact:original' }], locale: 'en' } },
      checkAt: '2025-01-01T00:00:00.000Z', status: 'running',
    })
    await h.kernel.maintenance.advance()
    expect(h.queued.filter(item => item.kind === 'notice').map(item => item.clientMessageId)).toEqual([clientMessageId])
    expect(h.queued.find(item => item.clientMessageId === clientMessageId)?.cards).toEqual([{ kind: 'artifact', id: 'artifact:original' }])
    expect((await h.repository.findSessionById(session.id))?.activeRun?.clientMessageId).toBe(clientMessageId)
  })

  test('a queued system wake cannot open while another tool has an unknown outcome', async () => {
    const h = createHarness(() => {})
    const { session, threadId } = await h.start({ mode: 'task' })
    const objective = (await h.repository.findOpenObjective(session.id))!
    const timestamp = new Date().toISOString()
    const staleAt = '2025-01-01T00:00:00.000Z'
    await h.repository.recordToolIntent({ id: 'unknown-before-wake', sessionId: session.id, objectiveId: objective.id,
      objectiveRevision: objective.revision, callId: 'unknown-before-wake', name: 'write_script', args: { request: 'x' }, argsHash: 'unknown-before-wake',
      idempotencyKey: `${session.id}:unknown-before-wake`, timestamp: staleAt })
    await h.repository.markToolCallUnknown(session.id, 'unknown-before-wake', { timestamp, intentStaleBefore: timestamp })
    await h.repository.updateSession(session.id, { activeRun: { runId: 'chat:queued-wake', messageId: 'assistant:queued-wake',
      clientMessageId: `${session.id}:wake:queued-wake`, objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision }, status: 'running' })
    const opened = await h.kernel.turns.open({ threadId, runId: 'chat:queued-wake', assistantMessageId: 'assistant:queued-wake', locale: 'en',
      trigger: { messageId: 'system-message', clientMessageId: `${session.id}:wake:queued-wake`, role: 'system', text: 'wake', attachments: [] } })
    expect(opened).toBeUndefined()
    const reconciled = await h.repository.findSessionById(session.id)
    expect(reconciled?.activeRun).toBeUndefined()
    expect(reconciled).toMatchObject({ workStatus: 'reconciling', wakePending: false })
    expect((await h.repository.findObjective(objective.id))?.status).toBe('reconciling')
  })
})
