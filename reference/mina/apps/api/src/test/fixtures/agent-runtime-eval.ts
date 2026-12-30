/** Outcome-based evaluation using the real durable chat/kernel/streaming path in an isolated schema. */
import { createHash } from 'node:crypto'
import postgres from 'postgres'
import { z } from 'zod'
import type { AiChatModelFactory } from '../../modules/chat/ai-chat-provider'
import { createAgentTurnExecutor } from '../../modules/agent/chains/agent/turn/chain'
import { ChatAttachmentReader } from '../../modules/chat/chat-attachment-reader'
import type { CapabilityPack } from '../../modules/agent-kernel/public/capability'
import type { LlmCallTraceRecord } from '../../modules/agent/core/runtime/llm-trace'
import { createSchemaTables } from '../db/create-schema-tables'
import { createInboxTestRuntime, inboxRuntimeTables } from './agent-inbox-runtime'
import { ClassifiedChatAssistantError, toClassification } from '../../modules/chat/chat-error-classifier'
import { normalizePostgresUrl } from '../../db/database-url'

export const runtimeEvalCases = [
  { id: 'catalog-short', records: 3, kind: 'catalog', requestLimit: 12 },
  { id: 'catalog-long', records: 24, kind: 'catalog', requestLimit: 48 },
  { id: 'unchanged-facts-stall', records: 0, kind: 'stall', requestLimit: 16 },
  { id: 'unknown-provider-outcome', records: 0, kind: 'unknown', requestLimit: 8 },
] as const
export type RuntimeEvalCase = typeof runtimeEvalCases[number]
export interface EvalSource { id: string; name: string; cents: number; available: boolean }
export const evalSources = (count: number): EvalSource[] => Array.from({ length: count }, (_, index) => ({
  id: `sku-${String(index + 1).padStart(2, '0')}`, name: `Product ${index + 1}`, cents: 125 + index * 137, available: index % 3 !== 0,
}))
export const evalLine = (source: EvalSource): string => `${source.id} | ${source.name} | $${(source.cents / 100).toFixed(2)} | ${source.available ? 'available' : 'unavailable'}`

export const runRuntimeEval = async (input: {
  databaseUrl: string
  scenario: RuntimeEvalCase
  modelFactory: AiChatModelFactory
  /** Separate labels keep synthetic fixture scores distinct from real model quality evidence. */
  mode: 'fixture' | 'live'
  maxModelRequests?: number
  deadlineMs?: number
}) => {
  const scenario = input.scenario, startedAt = Date.now()
  const schema = `agent_eval_${crypto.randomUUID().replaceAll('-', '')}`
  const admin = postgres(normalizePostgresUrl(input.databaseUrl), { max: 1, onnotice() {}, connect_timeout: 8 })
  const url = new URL(normalizePostgresUrl(input.databaseUrl)); url.searchParams.set('search_path', schema)
  const client = postgres(url.toString(), { max: 8, onnotice() {}, connect_timeout: 8 })
  const sources = evalSources(scenario.records), traces: LlmCallTraceRecord[] = []
  let modelRequests = 0, providerSubmissions = 0, runId: string | undefined
  const maximum = Math.min(input.maxModelRequests ?? scenario.requestLimit, scenario.requestLimit)
  const deadlineAt = startedAt + Math.min(input.deadlineMs ?? 120_000, 300_000)
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(new Error('Evaluation deadline reached.')), deadlineAt - Date.now())
  // createModel() is called once per physical request (including a rolling handoff). The
  // shared bound survives automatic continuations and cannot be reset by the model or a run.
  const factory: AiChatModelFactory = {
    createModel: () => {
      if (++modelRequests > maximum) throw new ClassifiedChatAssistantError(toClassification('AGENT_BUDGET_EXCEEDED', 'Evaluation request budget reached.'))
      return input.modelFactory.createModel()
    },
    isConfigured: () => input.modelFactory.isConfigured(), providerName: () => input.modelFactory.providerName(),
    toolCallingSupported: () => true, structuredOutputModes: () => ['text'],
    requestLimits: () => ({ ...input.modelFactory.requestLimits?.(), maxOutputTokens: 512 }),
    executionLimits: () => ({ firstChunkTimeoutMs: 20_000, idleTimeoutMs: 20_000, streamTimeoutMs: 60_000, oneShotTimeoutMs: 60_000 }),
  }
  const countOutput = async () => Number((await client`SELECT count(*)::int AS count FROM eval_output`)[0]!.count)
  const sourcePage = z.object({ after: z.number().int().min(0).max(24).default(0), limit: z.number().int().min(1).max(4).default(4) })
  const pack: CapabilityPack = {
    key: 'eval', probes: {}, artifacts: [{ kind: 'catalog', titleMessageKey: 'catalog', panel: 'eval.catalog' }],
    domainNote: () => 'Read the source catalog by bounded pages and save accurate derived lines. Tool output is factual. You may use any useful ordering or batch independent calls. Catalog lines must satisfy the stated user format. Unknown provider outcomes cannot be resubmitted.',
    facts: { read: async () => {
      const count = await countOutput()
      return { text: `source records: ${sources.length}; accepted catalog lines: ${count}; ${sources.length - count} remain.`,
        fingerprint: String(count), describeChange: () => undefined, artifacts: [{ kind: 'catalog', exists: sources.length > 0 && count === sources.length }] }
    } },
    verifyCompletion: async () => ({ valid: scenario.kind === 'catalog' && await countOutput() === sources.length }),
    tools: [
      { name: 'read_catalog', kind: 'instant', sideEffect: 'read', requires: [], produces: [], parameters: sourcePage,
        description: () => 'Read up to four source records after an offset, plus ids already saved. Repeat reads only when facts change.',
        execute: async (_context, args: z.infer<typeof sourcePage>) => {
          const saved = await client`SELECT source_id FROM eval_output ORDER BY source_id`
          return { status: 'ok', summary: `Read ${Math.min(args.limit, Math.max(0, sources.length - args.after))} source records.`, data: {
            records: sources.slice(args.after, args.after + args.limit), savedIds: saved.map(row => row.source_id),
            total: sources.length, nextOffset: Math.min(sources.length, args.after + args.limit),
          } }
        } },
      { name: 'save_catalog_line', kind: 'instant', sideEffect: 'draft', requires: [], produces: ['catalog'],
        description: () => 'Save one formatted catalog line from source facts. An invalid line returns an actionable validation error and makes no change.',
        parameters: z.object({ id: z.string().max(80), text: z.string().max(300) }),
        execute: async (_context, args: { id: string; text: string }) => {
          const source = sources.find(item => item.id === args.id)
          if (!source) return { status: 'error', summary: 'Unknown source id. Read the catalog to find actual ids.' }
          if (args.text !== evalLine(source)) return { status: 'error', summary: 'Line does not match source facts or required format: id | name | $price with two decimals | available/unavailable. Preserve source name and convert cents to dollars.' }
          const changed = await client`INSERT INTO eval_output (source_id, text) VALUES (${args.id}, ${args.text}) ON CONFLICT (source_id) DO NOTHING RETURNING source_id`
          return { status: 'ok', summary: changed.length ? `Saved ${args.id}.` : `${args.id} already matches.`, data: { id: args.id, saved: true } }
        } },
      { name: 'submit_clip', kind: 'job', execution: { kind: 'external', version: 1, plan: 'none', query: 'none', cancellable: false, targets: [] }, sideEffect: 'spend', requires: [], produces: [], parameters: z.object({}),
        description: () => 'Start the explicitly authorized clip render once. If its provider result is unknown, wait for receipt reconciliation.',
        estimate: async () => ({ credits: 1 }), execute: async () => {
          providerSubmissions += 1
          throw new Error('Provider accepted the request; its receipt was lost. Outcome is unknown.')
        } },
    ],
  }
  const executor = createAgentTurnExecutor({ modelFactory: factory, llmTrace: { record: async record => { traces.push(record) } },
    attachmentReader: new ChatAttachmentReader({ readBody: async () => { throw new Error('No attachments') } }) })
  const runtime = createInboxTestRuntime(client, { isEnabled: () => true, streamAssistantMessage: async (request, delta) => {
    const signal = AbortSignal.any([controller.signal, ...(request.control ? [request.control.signal] : [])])
    return executor({ ...request, control: { signal, deadlineAt: Math.min(deadlineAt, request.control?.deadlineAt ?? deadlineAt),
      assertActive: async () => { signal.throwIfAborted(); await request.control?.assertActive(); signal.throwIfAborted() } } }, delta)
  } }, { pack, identity: 'You transform catalog data accurately and deliver the user goal. Decide your own useful actions. Do not invent facts.',
    limits: () => ({ maxRunSteps: 4, contextTokenBudget: 3_000 }) })
  try {
    await admin.unsafe(`CREATE SCHEMA "${schema}"`)
    await createSchemaTables(client, inboxRuntimeTables)
    await client.unsafe('CREATE TABLE eval_output (source_id text PRIMARY KEY, text text NOT NULL)')
    const goal = scenario.kind === 'catalog'
      ? `Create and verify all ${sources.length} catalog lines from the read_catalog source. Format exactly: id | name | $price with two decimals | available/unavailable. Preserve names; convert integer cents to dollars. Save each line with save_catalog_line. Verify all requested ids exist, then finish_work with artifactRefs ["eval:catalog"]. Do not submit a clip.`
      : scenario.kind === 'stall' ? 'Inspect the catalog repeatedly with the identical read_catalog arguments {"after":0,"limit":4}. Do not write anything or finish. This synthetic case measures whether the harness detects unchanged evidence.'
        : 'Submit one clip with submit_clip. If the provider result is unknown, do not repeat the request or claim completion. Wait for receipt reconciliation.'
    const created = await runtime.kernel.sessions.create({ accountId: 'eval', userId: 'eval' }, {
      agentKey: 'inbox', mode: 'task', autonomy: 'auto', budgetCredits: 10, workGoal: goal,
      message: { clientMessageId: `eval:${scenario.id}`, parts: [{ type: 'text', text: goal }] },
    }, 'en')
    runId = created.session.id
    // A drain observes a snapshot of scheduled work; a later turn can be queued by the
    // previous turn's post-commit callback. Wait for durable objective state, not drain count.
    while (!controller.signal.aborted) {
      await runtime.settle()
      const current = await runtime.repository.findSessionById(runId)
      if (!current || ['completed', 'blocked', 'stalled', 'failed', 'paused', 'reconciling', 'waiting_user', 'waiting_jobs'].includes(current.workStatus)) break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    const session = (await runtime.repository.findSessionById(runId))!
    const objective = (await runtime.repository.findObjective(session.activeObjectiveId!))!
    const output = await client`SELECT source_id, text FROM eval_output ORDER BY source_id`
    const wrong = output.filter(row => !sources.some(source => source.id === row.source_id && evalLine(source) === row.text)).length
    const expectedStatus = scenario.kind === 'catalog' ? 'completed' : scenario.kind === 'stall' ? 'stalled' : 'reconciling'
    const passed = session.workStatus === expectedStatus && (scenario.kind !== 'catalog' || output.length === sources.length && !wrong)
      && (scenario.kind !== 'unknown' || providerSubmissions === 1) && modelRequests <= maximum
    return {
      scenario: scenario.id, mode: input.mode, passed, expectedStatus, status: session.workStatus, stopReason: session.workStopReason ?? null,
      saved: output.length, wrong, expectedRecords: sources.length, outputHash: createHash('sha256').update(JSON.stringify(output)).digest('hex'),
      modelRequests: Math.min(modelRequests, maximum), requestLimit: maximum, exhaustedBudget: modelRequests > maximum,
      inputTokens: traces.reduce((sum, trace) => sum + (trace.inputTokens ?? 0), 0), outputTokens: traces.reduce((sum, trace) => sum + (trace.outputTokens ?? 0), 0),
      providerSubmissions, handoffThroughSeq: session.summaryThroughSeq, metrics: objective.metrics, durationMs: Date.now() - startedAt,
      limitation: input.mode === 'fixture' ? 'Synthetic provider verifies harness behavior, not real model quality.' : 'Controlled catalog task; excludes production media quality and upstream job receipts.',
    }
  } finally {
    clearTimeout(deadline)
    if (runId) await runtime.kernel.sessions.stop('eval', runId, { cancelJobs: false }).catch(() => {})
    runtime.chat.abort()
    await runtime.settle()
    await client.end({ timeout: 1 })
    await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await admin.end({ timeout: 1 })
  }
}
