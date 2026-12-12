/**
 * Probe the same streaming adapter and model-call path used by agent.turn.
 * Dry by default. --live sends at most one bounded request; --roundtrip permits a second
 * request to verify that the provider consumes the structured tool result.
 * Logs contain protocol metadata only, never credentials or provider response bodies.
 */
import { OpenAiCompatibleChatModelFactory } from '../apps/api/src/modules/chat/ai-chat-provider'
import { streamChainText } from '../apps/api/src/modules/agent/core/runtime/llm-stream'
import { modelFailureDetails } from '../apps/api/src/lib/ai/model-errors'
import { ClassifiedChatAssistantError } from '../apps/api/src/modules/chat/chat-error-classifier'
import { createDbClient } from '../apps/api/src/db/client'
import { DrizzleModelCapabilityStore } from '../apps/api/src/modules/ai-routing/model-capabilities'

const baseUrl = (process.env.AGENT_TOOL_PROBE_BASE_URL ?? process.env.MINA_AI_BASE_URL ?? 'http://localhost:8080/v1').replace(/\/+$/, '')
const model = process.env.AGENT_TOOL_PROBE_MODEL ?? process.env.MINA_AI_MODEL ?? 'model-under-test'
const apiKey = process.env.AGENT_TOOL_PROBE_KEY ?? process.env.MINA_AI_API_KEY ?? ''
const providerName = process.env.AGENT_TOOL_PROBE_PROVIDER ?? process.env.MINA_AI_PROVIDER_NAME ?? 'probe'
const live = process.argv.includes('--live')
const roundtrip = process.argv.includes('--roundtrip')
const persist = process.argv.includes('--persist')
const probeDatabaseUrl = process.env.AGENT_TOOL_PROBE_DATABASE_URL
const routeId = process.env.AGENT_TOOL_PROBE_ROUTE_ID
const tools = [{ name: 'probe_tool', description: 'Echo a deterministic value.', inputSchema: {
  type: 'object', properties: { value: { type: 'string', enum: ['probe'] } }, required: ['value'], additionalProperties: false,
} }]

console.log(JSON.stringify({ kind: 'probe', model, provider: providerName, live, stream: true, persist, maxRequests: roundtrip ? 2 : 1, maxOutputTokensPerRequest: 256 }))
if (!live) {
  console.log('Dry run. Use --live for one streaming request, or --live --roundtrip to include tool-result continuation.')
  process.exit(0)
}
if (!apiKey) { console.error('A probe key is required (AGENT_TOOL_PROBE_KEY or MINA_AI_API_KEY).'); process.exit(1) }
if (persist && (!probeDatabaseUrl || !routeId)) { console.error('Persisting a successful probe requires AGENT_TOOL_PROBE_DATABASE_URL and AGENT_TOOL_PROBE_ROUTE_ID.'); process.exit(1) }

// A probe must be finite even when a gateway accepts the connection but never emits a chunk.
// These limits are deliberately shorter than production generation limits and apply to each of
// the at-most-two requests below.
const modelFactory = new OpenAiCompatibleChatModelFactory({ apiKey, baseUrl, model, providerName, timeoutMs: 8_000, supportsToolCalling: true,
  executionLimits: { firstChunkTimeoutMs: 8_000, idleTimeoutMs: 8_000, streamTimeoutMs: 20_000, oneShotTimeoutMs: 20_000 } })
const messages: Parameters<typeof streamChainText>[2]['messages'] = [{ role: 'user', content: 'Call probe_tool exactly once with value "probe". After receiving its tool result, reply with exactly PROBE_OK without further calls.' }]
const system = 'This is a bounded tool protocol probe. Use the native tool protocol. Never emit XML or a JSON action envelope.'
const input = { accountId: 'agent-protocol-probe', userId: 'agent-protocol-probe', history: [], locale: 'en' as const }
const traces: Array<{ finishReason?: string; inputTokens?: number; outputTokens?: number }> = []
const deps = { modelFactory, llmTrace: { record: async (record: { finishReason?: string; inputTokens?: number; outputTokens?: number }) => {
  traces.push({ ...(record.finishReason !== undefined ? { finishReason: record.finishReason } : {}),
    ...(record.inputTokens !== undefined ? { inputTokens: record.inputTokens } : {}), ...(record.outputTokens !== undefined ? { outputTokens: record.outputTokens } : {}) })
} } }

try {
  let calls: Array<{ id: string; name: string; args: unknown }> = []
  await streamChainText(deps, input, {
    system, messages, tools, onToolCalls: next => { calls = [...next] },
    purpose: 'generate', stepId: 'probe.tool', maxAttempts: 1, maxOutputTokens: 256, maxCharacters: 2_000, temperature: 0,
  })
  const call = calls[0]
  if (calls.length !== 1 || !call?.id || call.name !== 'probe_tool' || !call.args || typeof call.args !== 'object' || !('value' in call.args) || call.args.value !== 'probe') {
    console.error(JSON.stringify({ kind: 'result', ok: false, reason: 'native_tool_call_invalid', calls: calls.length, traces })); process.exit(1)
  }
  if (roundtrip) {
    messages.push({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: call.id, toolName: call.name, input: { value: 'probe' } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: call.id, toolName: call.name, output: { type: 'json', value: { value: 'probe', status: 'ok' } } }] })
    let unexpectedCalls = 0
    const answer = await streamChainText(deps, input, {
      system, messages, tools, onToolCalls: next => { unexpectedCalls = next.length },
      purpose: 'generate', stepId: 'probe.continue', maxAttempts: 1, maxOutputTokens: 256, maxCharacters: 2_000, temperature: 0,
    })
    if (answer.trim() !== 'PROBE_OK' || unexpectedCalls) {
      console.error(JSON.stringify({ kind: 'result', ok: false, reason: 'tool_result_continuation_invalid', traces })); process.exit(1)
    }
  }
  if (persist) {
    const db = createDbClient(probeDatabaseUrl!, 1)
    try {
      const store = new DrizzleModelCapabilityStore(db)
      const existing = (await store.load([routeId!])).find(row => row.model === model)
      await store.save({
        ...(existing ?? {}), routeId: routeId!, model, toolCalling: true, updatedAt: new Date(),
      })
    } finally { await db.$client.end({ timeout: 1 }) }
  }
  console.log(JSON.stringify({ kind: 'result', ok: true, nativeToolCall: true, toolResultRoundtrip: roundtrip, ...(persist ? { persisted: { routeId } } : {}), traces }))
} catch (error) {
  const details = modelFailureDetails(error)
  console.error(JSON.stringify({ kind: 'result', ok: false, reason: 'streaming_probe_failed',
    code: error instanceof ClassifiedChatAssistantError ? error.classification.code : 'probe_error',
    httpStatus: details.httpStatus, requestOutcome: details.requestOutcome, traces }))
  process.exit(1)
}
