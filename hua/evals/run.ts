/** Run deterministic model responses through the production Agent loop and price the captured requests. */
import { createHash } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { estimateMessage, estimateToolsTokens } from '@deepseek-ai/dsh-token-meter/estimate'
import type { Recording } from './recordings.ts'

export class Playback extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(readonly recording: Recording) {
    super()
    if ((process.env.HUA_MODEL_MODE ?? 'mock') !== 'mock') throw new Error('PRE-1 requires HUA_MODEL_MODE=mock')
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model, inputModalities: ['text', 'image'] }
  }

  override async *stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(request)
    const reply = this.recording.replies[this.requests.length - 1]
    if (reply === undefined) throw new Error('Unexpected extra model request')
    if (typeof reply === 'string') {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } else {
      const id = ToolCallId('call-' + this.requests.length)
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: reply.name, arguments: JSON.stringify(reply.args) } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    }
  }
}

function tokens(request: GenerateOptions) {
  const header = { config: { provider: request.provider, model: request.model }, ...request.tools && { tools: request.tools } }
  return estimateToolsTokens(header) + request.messages.reduce((sum, message) => {
    if (message.id === undefined) throw new Error('Expected a logged Agent message')
    return sum + estimateMessage(message)
  }, 0)
}

/** Measure the actual system content, excluding per-message identities. */
export function prefix(request: GenerateOptions) {
  const system = request.messages.find(message => message.role === 'system')
  if (!system) throw new Error('Missing system prefix')
  return createHash('sha256').update(JSON.stringify(system.content)).digest('hex')
}

export async function replay(agent: Agent, adapter: Playback) {
  agent.followup(createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: adapter.recording.prompt }],
  }))
  await agent.whenIdle()
  const events = await agent.session.readEvents()
  const tools = events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
  const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  const requests = adapter.requests
  const first = requests[0]
  if (!first) throw new Error('No recorded model request')
  const seen = new Set<string>()
  const facts = requests.map(request => request.messages.reduce((sum, message) => {
    if (message.id === undefined || message.role !== 'user' || message.source?.kind !== 'hua-facts' || seen.has(message.id)) return sum
    seen.add(message.id)
    return sum + estimateMessage(message)
  }, 0))
  return {
    events, tools, results, facts, prefixes: requests.map(prefix),
    errors: results.flatMap((result, index) => result.isError ? [index] : []),
    firstTokens: tokens(first),
    inputTokens: requests.reduce((sum, request) => sum + tokens(request), 0),
    resultTokens: results.reduce((sum, message) => sum + estimateMessage(message), 0),
  }
}
