import { expect, test } from 'bun:test'
import { disabledKnowledgeRuntime } from './disabled-knowledge-runtime'

test('disabled runtime binds off and short-circuits without accessing task facts', async () => {
  expect(await disabledKnowledgeRuntime.bindRun({ assistantRunId: 'r', accountId: 'a', actorIsAdmin: false, promptSource: 'system', credentialSource: 'system' })).toEqual({ id: null, decision: 'off', reason: 'runtime_disabled' })
  const inaccessible = new Proxy({} as Parameters<typeof disabledKnowledgeRuntime.resolveTarget>[0], { get() { throw new Error('Disabled runtime must not read user input') } })
  expect(await disabledKnowledgeRuntime.prepareBatch(inaccessible as unknown as Parameters<typeof disabledKnowledgeRuntime.prepareBatch>[0])).toEqual([])
  expect(await disabledKnowledgeRuntime.resolveTarget(inaccessible)).toMatchObject({ text: '', tokenCount: 0, visibility: 'user', degradedReason: 'runtime_disabled' })
})
