/** Real kernel/chat/streaming evaluation on synthetic catalog records in disposable schemas. */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { OpenAiCompatibleChatModelFactory } from '../apps/api/src/modules/chat/ai-chat-provider'
import { runRuntimeEval, runtimeEvalCases } from '../apps/api/src/test/fixtures/agent-runtime-eval'
import { createEvalProvider } from '../apps/api/src/test/fixtures/agent-eval-provider'

const live = process.argv.includes('--live'), fixture = process.argv.includes('--fixture')
if (live && fixture) throw new Error('Choose --live or --fixture.')
const argument = (name: string) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const only = argument('only'), selected = only ? runtimeEvalCases.filter(item => item.id === only) : [...runtimeEvalCases]
if (!selected.length) throw new Error('Unknown runtime evaluation case.')
const maximum = argument('max-requests') ? Number(argument('max-requests')) : undefined
if (maximum !== undefined && (!Number.isInteger(maximum) || maximum < 1 || maximum > 48)) throw new Error('--max-requests must be 1..48.')
if (live && !only) throw new Error('Live evaluation requires --only=<case>; one bounded scenario per invocation.')
console.log(JSON.stringify({ kind: 'eval-plan', live, fixture, cases: selected.map(item => ({ id: item.id, records: item.records,
  maxRequests: Math.min(maximum ?? item.requestLimit, item.requestLimit) })) }))
if (!live && !fixture) process.exit(0)
if (fixture && process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Run fixture evaluation using scripts/test-offline.py --script.')
const databaseUrl = fixture ? process.env.MINA_POSTGRES_TEST_DATABASE_URL : process.env.AGENT_RUNTIME_EVAL_DATABASE_URL
if (!databaseUrl) throw new Error('A disposable evaluation database URL is required; business database defaults are not used.')
const config = { apiKey: process.env.AGENT_RUNTIME_EVAL_KEY, baseUrl: process.env.AGENT_RUNTIME_EVAL_BASE_URL,
  model: process.env.AGENT_RUNTIME_EVAL_MODEL, providerName: process.env.AGENT_RUNTIME_EVAL_PROVIDER ?? 'evaluation' }
if (live && (!config.apiKey || !config.baseUrl || !config.model)) throw new Error('Live evaluation requires AGENT_RUNTIME_EVAL_KEY, BASE_URL and MODEL.')
const results = []
for (const scenario of selected) {
  const local = fixture ? createEvalProvider(scenario) : undefined
  try {
    const result = await runRuntimeEval({ databaseUrl, scenario, mode: fixture ? 'fixture' : 'live',
      modelFactory: new OpenAiCompatibleChatModelFactory(local ? { apiKey: 'local', baseUrl: local.baseUrl, model: 'fixture', providerName: 'synthetic-fixture', supportsToolCalling: true } : { ...config, supportsToolCalling: true }),
      ...(maximum !== undefined ? { maxModelRequests: maximum } : {}),
    })
    results.push(result)
    console.log(JSON.stringify({ kind: 'eval-result', ...result }))
  } finally { await local?.server.stop(true) }
}
const catalogs = results.filter(result => result.expectedStatus === 'completed')
const stalled = results.filter(result => result.expectedStatus === 'stalled')
const report = { version: 1, generatedAt: new Date().toISOString(), mode: fixture ? 'fixture' : 'live',
  passed: results.every(result => result.passed), summary: {
    cases: results.length, passed: results.filter(result => result.passed).length,
    prematureCompletionCount: results.filter(result => result.status === 'completed' && result.saved !== result.expectedRecords).length,
    falseStallRate: catalogs.length ? catalogs.filter(result => result.status === 'stalled').length / catalogs.length : null,
    repeatedReadDetectionRate: stalled.length ? stalled.filter(result => result.status === 'stalled').length / stalled.length : null,
    modelRequests: results.reduce((sum, result) => sum + result.modelRequests, 0),
    inputTokens: results.reduce((sum, result) => sum + result.inputTokens, 0), outputTokens: results.reduce((sum, result) => sum + result.outputTokens, 0),
    sampleScope: fixture ? 'Deterministic fixture cases only; these rates are not real-model quality estimates.' : 'Controlled synthetic cases only; these rates are not population-wide reliability estimates.',
  }, results }
const output = argument('out')
if (output) { await mkdir(dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n') }
if (!report.passed) process.exitCode = 1
