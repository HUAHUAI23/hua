import { expect, test } from 'bun:test'
import type { MinaDbClient } from '../../../db/client'
import { scriptCastEntries, scriptConfigurationRequests, scriptStepRunOutputs, scriptStepRuns, scripts } from '../../../db/schema'
import { ModelCallError } from '../../../lib/ai/model-errors'
import type { ScriptModelGateway } from '../capability/model-gateway'
import type { ScreenwritingRuntimeRepository } from '../runtime.repository'
import { ScriptCastAutomation } from './script-cast-automation'

/** In-memory query boundary; these tests exercise failure handling without a live database. */
function fixture(failCompleteSave = false) {
  let saved: Record<string, unknown> | undefined
  let completeSaves = 0
  const rows = (table: unknown): Record<string, unknown>[] => {
    if (table === scripts) return [{ id: 'script', locale: 'zh-Hans', castAutoSync: true }]
    if (table === scriptStepRuns) return [{ id: 'step' }]
    if (table === scriptStepRunOutputs) return [{ documentId: 'doc', version: 1, proposalId: 'proposal', content: '她决定留下。', canonical: '', proposalStatus: 'pending' }]
    if (table === scriptCastEntries) return []
    if (table === scriptConfigurationRequests) return saved ? [{ response: saved, createdAt: new Date() }] : []
    throw new Error('Unexpected table')
  }
  const db = {
    select() {
      let table: unknown
      const query = {
        from(value: unknown) { table = value; return query },
        where() { return query }, innerJoin() { return query }, leftJoin() { return query }, orderBy() { return query }, limit() { return query }, for() { return query },
        then<T, U>(resolve: (value: Record<string, unknown>[]) => T | PromiseLike<T>, reject?: (reason: unknown) => U | PromiseLike<U>) {
          return Promise.resolve(rows(table)).then(resolve, reject)
        },
      }
      return query
    },
    insert() { return { values: () => ({ onConflictDoNothing: () => ({ returning: async () => [{ id: 'claimed' }] }) }) } },
    update() {
      return { set: (value: { response: Record<string, unknown> }) => ({ where: async () => {
        if (value.response.status === 'complete') { completeSaves++; if (failCompleteSave) throw new Error('PRIVATE save failure') }
        saved = value.response
      } }) }
    },
    async transaction<T>(action: (tx: MinaDbClient) => Promise<T>) { return action(db as unknown as MinaDbClient) },
  }
  const events: Parameters<ScreenwritingRuntimeRepository['appendEvent']>[0][] = []
  const runtime = { appendEvent: async (event: Parameters<ScreenwritingRuntimeRepository['appendEvent']>[0]) => { events.push(event) } } as unknown as Pick<ScreenwritingRuntimeRepository, 'appendEvent'>
  return { db: db as unknown as MinaDbClient, runtime, events, saved: () => saved, completeSaves: () => completeSaves }
}

for (const outcome of ['truncated', 'configuration', 'persist'] as const) test(`cast diagnostics preserve existing failure status and public response: ${outcome}`, async () => {
  const h = fixture(outcome === 'persist')
  let calls = 0
  const gateway: ScriptModelGateway = {
    async generateCreativeText() { throw new Error('Unexpected creative call') },
    async extractStructuredData<T>(input: Parameters<ScriptModelGateway['extractStructuredData']>[0]) {
      calls++
      if (outcome === 'truncated') throw new ModelCallError('AI_OUTPUT_INCOMPLETE', { finishReason: 'length', secret: 'PRIVATE output' })
      if (outcome === 'configuration') throw new Error('SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED')
      return { value: input.schema.parse({ characters: [] }) as T, usage: { promptTokens: 1, completionTokens: 1, cachedTokens: 0 } }
    },
  }
  const service = new ScriptCastAutomation(h.db, gateway, undefined, undefined, h.runtime)
  await service.syncStep('account', 'script', 'step')
  expect(calls).toBe(1)
  expect(h.saved()).toMatchObject({ status: 'failed', error: 'SCRIPT_CAST_SYNC_FAILED', failure: {
    callId: 'cast_step_step', failurePhase: outcome === 'persist' ? 'persist' : outcome === 'configuration' ? 'prepare' : 'generation',
    errorCode: outcome === 'truncated' ? 'AI_OUTPUT_INCOMPLETE' : outcome === 'configuration' ? 'SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED' : 'SCRIPT_AUXILIARY_FAILED',
  } })
  const terminal = h.events.find(event => event.payload.phase === 'cast_failed')!
  expect(terminal.payload.failure).toEqual(h.saved()!.failure)
  expect(JSON.stringify(terminal)).not.toContain('PRIVATE')
  expect(await service.state('account', 'script')).not.toHaveProperty('failure')
  expect(h.completeSaves()).toBe(outcome === 'persist' ? 1 : 0)
})
