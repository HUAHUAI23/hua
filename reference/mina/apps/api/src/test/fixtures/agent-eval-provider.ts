import { evalLine, type EvalSource, type RuntimeEvalCase } from './agent-runtime-eval'

/** Deterministic HTTP peer for validating the evaluator. Its scores never represent an LLM. */
export const createEvalProvider = (scenario: RuntimeEvalCase, behavior: 'complete' | 'premature' | 'repeat' = 'complete') => {
  const known = new Map<string, EvalSource>(), saved = new Set<string>()
  let nextOffset = 0, count = 0, summaries = 0
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const body = await request.json() as { tools?: unknown[]; messages: Array<{ role: string; content?: unknown }> }
    count += 1
    for (const message of body.messages) {
      if (message.role !== 'tool' || typeof message.content !== 'string') continue
      let result: { data?: { records?: EvalSource[]; savedIds?: string[]; nextOffset?: number; id?: string; saved?: boolean } }
      try { result = JSON.parse(message.content) } catch { continue }
      for (const record of result.data?.records ?? []) known.set(record.id, record)
      for (const id of result.data?.savedIds ?? []) saved.add(id)
      if (result.data?.saved && result.data.id) saved.add(result.data.id)
      nextOffset = Math.max(nextOffset, result.data?.nextOffset ?? 0)
    }
    const compacting = !body.tools?.length
    if (compacting) summaries += 1
    const candidate = [...known.values()].find(record => !saved.has(record.id))
    const name = behavior === 'premature' ? 'finish_work'
      : scenario.kind === 'unknown' ? 'submit_clip'
        : scenario.kind === 'stall' || behavior === 'repeat' ? 'read_catalog'
          : candidate ? 'save_catalog_line' : saved.size === scenario.records ? 'finish_work' : 'read_catalog'
    const args = name === 'finish_work' ? { summary: 'The catalog is ready.', artifactRefs: ['eval:catalog'] }
      : name === 'save_catalog_line' ? { id: candidate!.id, text: evalLine(candidate!) }
        : name === 'read_catalog' ? { after: scenario.kind === 'stall' || behavior === 'repeat' ? 0 : nextOffset, limit: 4 } : {}
    const delta = compacting ? { role: 'assistant', content: 'Continue the same catalog task. Keep exact source names and two-decimal dollar prices; preserve the requested availability labels. Durable state and original history remain authoritative.' }
      : { role: 'assistant', tool_calls: [{ index: 0, id: `eval-${count}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
    const chunk = (data: object, reason: string | null) => `data: ${JSON.stringify({ id: `reply-${count}`, object: 'chat.completion.chunk', created: 1,
      model: 'fixture', choices: [{ index: 0, delta: data, finish_reason: reason }],
      usage: reason ? { prompt_tokens: 25, completion_tokens: 15, total_tokens: 40 } : null })}\n\n`
    return new Response(chunk(delta, null) + chunk({}, compacting ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  } })
  return { server, counts: () => ({ requests: count, summaries }), baseUrl: `${server.url}v1` }
}
