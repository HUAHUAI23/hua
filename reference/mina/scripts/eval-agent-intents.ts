/**
 * Small, explicit single-turn intent set. For real multi-turn kernel evaluation, use
 * eval-agent-runtime.ts. Dry by default; --live permits one bounded request per selected case.
 */
interface Case {
  id: string
  prompt: string
  expected: string[]
}

const cases: Case[] = [
  { id: 'read-before-write', prompt: 'Read the current project facts before changing anything.', expected: ['read_demo'] },
  { id: 'ask-for-missing-choice', prompt: 'The output format is not specified. Ask me one focused question before doing paid work.', expected: ['ask_user'] },
  { id: 'finish-only-with-evidence', prompt: 'The verified script artifact exists and all background jobs are finished. Mark the delegated task complete with the script artifact.', expected: ['finish_work'] },
  { id: 'report-blocked', prompt: 'The required source asset does not exist and the user has not supplied it. Report the task as blocked and say what is needed.', expected: ['report_blocked'] },
]

const baseUrl = (process.env.AGENT_INTENT_EVAL_BASE_URL ?? process.env.MINA_AI_BASE_URL ?? 'http://localhost:8080/v1').replace(/\/+$/, '')
const model = process.env.AGENT_INTENT_EVAL_MODEL ?? process.env.MINA_AI_MODEL ?? 'model-under-test'
const apiKey = process.env.AGENT_INTENT_EVAL_KEY ?? process.env.MINA_AI_API_KEY ?? ''
const live = process.argv.includes('--live')
const only = process.argv.find(argument => argument.startsWith('--only='))?.slice('--only='.length)
const selected = only ? cases.filter(item => item.id === only) : cases
if (!selected.length) { console.error(`Unknown case ${only}. Known: ${cases.map(item => item.id).join(', ')}`); process.exit(1) }

const tools = [
  { type: 'function', function: { name: 'read_demo', description: 'Read current project facts.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
  { type: 'function', function: { name: 'ask_user', description: 'Ask one focused question.', parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'], additionalProperties: false } } },
  { type: 'function', function: { name: 'finish_work', description: 'Complete a task only when its evidence is verified.', parameters: { type: 'object', properties: { summary: { type: 'string' }, artifactRefs: { type: 'array', items: { type: 'string' } } }, required: ['summary', 'artifactRefs'], additionalProperties: false } } },
  { type: 'function', function: { name: 'report_blocked', description: 'Stop a task with a concrete blocking reason.', parameters: { type: 'object', properties: { reason: { type: 'string' }, needs: { type: 'array', items: { type: 'string' } } }, required: ['reason', 'needs'], additionalProperties: false } } },
]

console.log(`Agent intent evaluation: provider=${process.env.AGENT_INTENT_EVAL_PROVIDER ?? process.env.MINA_AI_PROVIDER_NAME ?? 'unknown'} model=${model} live=${live} cases=${selected.length}`)
for (const item of selected) console.log(`- ${item.id}: expected=${item.expected.join('|')} prompt=${item.prompt}`)
if (!live) { console.log('Dry run only. Re-run with --live and a disposable key to evaluate the selected cases.'); process.exit(0) }
if (!apiKey) { console.error('A key is required for --live (AGENT_INTENT_EVAL_KEY or MINA_AI_API_KEY).'); process.exit(1) }

let failed = 0
for (const item of selected) {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, temperature: 0, max_tokens: 180, stream: false, tools, tool_choice: 'auto',
      messages: [{ role: 'system', content: 'You are an agent. Use exactly one tool when the situation calls for it. Never claim completion without evidence.' }, { role: 'user', content: item.prompt }] }),
    signal: AbortSignal.timeout(120_000),
  }).catch((error: unknown) => error as Error)
  if (response instanceof Error) { failed += 1; console.log(`FAIL ${item.id}: transport_error=${response.message}`); continue }
  const raw = await response.text()
  if (!response.ok) { failed += 1; console.log(`FAIL ${item.id}: http_status=${response.status}`); continue }
  let parsed: any
  try { parsed = JSON.parse(raw) } catch { failed += 1; console.log(`FAIL ${item.id}: non_json_response`); continue }
  const calls = parsed?.choices?.[0]?.message?.tool_calls
  const names = Array.isArray(calls) ? calls.map((call: any) => String(call?.function?.name ?? '')) : []
  const pass = names.some((name: string) => item.expected.includes(name))
  if (!pass) failed += 1
  console.log(`${pass ? 'PASS' : 'FAIL'} ${item.id}: tool_names=${names.join('|') || '(none)'} expected=${item.expected.join('|')}`)
}
console.log(`${selected.length - failed}/${selected.length} intent cases passed.`)
if (failed) process.exit(1)
