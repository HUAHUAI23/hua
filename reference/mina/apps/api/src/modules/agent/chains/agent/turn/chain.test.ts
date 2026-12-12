import { describe, expect, test } from 'bun:test'
import { APICallError, MissingToolResultsError } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'

import type { AiChatModelFactory } from '../../../../chat/ai-chat-provider'
import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import type { ToolLoopAdvance, ToolLoopSession } from '../../../../chat/conversation-context'
import { createAgentTurnExecutor } from './chain'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const textStream = (text: string) => ({ stream: simulateReadableStream({ chunks: [
  { type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: text }, { type: 'text-end' as const, id: 't' },
  { type: 'finish' as const, finishReason: { raw: 'stop', unified: 'stop' as const }, usage },
], initialDelayInMs: null, chunkDelayInMs: null }) })

type Step = Parameters<ToolLoopSession['advance']>[0]

/** A relay that answers 200, sends a blank and then an error inside the stream (as one that mangles a tool name does). */
const streamedFailure = (message: string) => ({ stream: simulateReadableStream({ chunks: [
  { type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: ' ' },
  { type: 'error' as const, error: message },
  { type: 'finish' as const, finishReason: { raw: 'error', unified: 'error' as const }, usage },
], initialDelayInMs: null, chunkDelayInMs: null }) })

type Reply = string | Error | { streamed: string }

type Expected = { request: string; mustAct: boolean } | undefined
const harness = (options: { native: boolean; replies: Reply[]; advances: ToolLoopAdvance[]; learns?: boolean; expects?: Array<string | Expected>; toolReply?: (call: { tools?: unknown[]; toolChoice?: unknown }) => { stream: ReadableStream<unknown> } | undefined }) => {
  const systems: string[] = []
  const prompts: string[] = []
  const choices: string[] = []
  const offeredTools: boolean[] = []
  let learning = false
  const model = new MockLanguageModelV3({ doStream: async call => {
    systems.push(String(call.prompt.find(message => message.role === 'system')?.content ?? ''))
    prompts.push(JSON.stringify(call.prompt.filter(message => message.role !== 'system')))
    offeredTools.push(Boolean(call.tools?.length))
    choices.push(call.toolChoice?.type ?? 'none')
    const special = options.toolReply?.(call as never)
    if (special) return special as ReturnType<typeof textStream>
    // A background probe started at the run's beginning has answered by the next step.
    if (learning) native = true
    const next = options.replies.shift()
    if (next instanceof Error) throw next
    if (next && typeof next === 'object') return streamedFailure(next.streamed)
    return textStream(next ?? '')
  } })
  let native = options.native
  let rejected = 0
  let suspected = 0
  const modelFactory: AiChatModelFactory = {
    createModel: () => model, isConfigured: () => true, providerName: () => 'test',
    toolCallingSupported: () => native, rejectToolCalling: () => { rejected += 1; native = false },
    suspectToolCalling: () => { suspected += 1 },
    ...(options.learns ? { learnToolCalling: () => { learning = true } } : {}),
  }
  const steps: Step[] = []
  const session: ToolLoopSession = {
    system: 'You make ads.', maxSteps: 6,
    tools: [{ name: 'generate_clips', description: 'Generates the clips.', inputSchema: { type: 'object', properties: {} } }],
    entries: async () => [{ role: 'user', text: 'make the clips' }],
    advance: async step => { steps.push(step); return options.advances.shift() ?? { continue: false } },
    ...(options.expects ? { expectsActions: async (protocol: 'native' | 'envelope') => {
      asked += 1
      protocols.push(protocol)
      const next = options.expects!.shift()
      return typeof next === 'string' ? { request: next, mustAct: true } : next
    } } : {}),
  }
  let asked = 0
  const protocols: string[] = []
  const input = {
    accountId: 'account_1', userId: 'user_1', history: [],
    run: { assistantMessageId: 'assistant_1', attempt: 1, chainKey: 'agent.turn', id: 'run_1' },
    conversation: { kind: 'tool_loop', session, report: {} },
  } as unknown as GenerateAssistantMessageInput
  const deltas: string[] = []
  const run = () => createAgentTurnExecutor({ modelFactory, llmTrace: { record: async () => undefined } } as never)(input, async delta => { deltas.push(delta.delta) })
  return { run, session, modelFactory, steps, deltas, systems, prompts, offeredTools, rejected: () => rejected, suspected: () => suspected, asked: () => asked, protocols, choices }
}

const rejection = new APICallError({ message: 'tools is not supported for this model', url: 'https://relay.example/v1/chat/completions',
  requestBodyValues: {}, statusCode: 400, responseBody: JSON.stringify({ error: { message: 'tools is not supported for this model', param: 'tools' } }) })

describe('agent turn chain', () => {
  test('a failed compaction uses the bounded transcript and does not repeat within the segment', async () => {
    const h = harness({ native: false, replies: [new Error('summary unavailable'), '<actions>[{"tool":"generate_clips","args":{}}]</actions>', 'Done.'],
      advances: [{ continue: true }, { continue: false }] })
    let attempts = 0
    h.session.compaction = async () => { attempts += 1; return { throughSeq: 20, source: 'old evidence', save: async () => { throw new Error('must not save a failed summary') } } }
    await h.run()
    expect(attempts).toBe(1)
    expect(h.steps).toHaveLength(2)
    expect(h.prompts[1]).toContain('make the clips')
  })

  test('a late summary cannot trigger another model step after ownership changes', async () => {
    const h = harness({ native: false, replies: ['Summary.'], advances: [] })
    h.session.compaction = async () => ({ throughSeq: 20, source: 'old evidence', save: async () => false })
    await h.run()
    expect(h.steps).toHaveLength(0)
    expect(h.prompts).toHaveLength(1)
  })

  test('model capacity is forwarded to context assembly with room for tools and output', async () => {
    const h = harness({ native: true, replies: ['Done.'], advances: [{ continue: false }] })
    h.modelFactory.requestLimits = () => ({ maxOutputTokens: 4000 })
    h.modelFactory.contextWindowTokens = () => 16_000
    let requestedBudget = 0
    h.session.entries = async options => { requestedBudget = options?.budget ?? 0; return [{ role: 'user', text: 'Goal' }] }
    await h.run()
    expect(requestedBudget).toBeGreaterThan(4000)
    expect(requestedBudget).toBeLessThan(13_000)
  })

  test('an envelope step ends with the reply format restated next to where the model writes; a native step does not', async () => {
    const envelope = harness({ native: false, replies: ['Done.'], advances: [{ continue: false }] })
    await envelope.run()
    const last = (JSON.parse(envelope.prompts[0]!) as Array<{ role: string; content: Array<{ text?: string }> | string }>).at(-1)!
    expect(last.role).toBe('user')
    expect(JSON.stringify(last.content)).toMatch(/<notice>[\s\S]*<actions>[\s\S]*<\/notice>/)
    // Never recorded: the step reads as the model wrote it.
    expect(envelope.steps[0]).toEqual({ text: 'Done.', calls: [] })

    const native = harness({ native: true, replies: ['Done.'], advances: [{ continue: false }] })
    await native.run()
    expect(native.prompts[0]).not.toContain('<notice>')
  })

  test('a provider that rejects native tools gets the same step again in the text envelope', async () => {
    const h = harness({ native: true, replies: [rejection, 'Generating.\n<actions>[{"tool":"generate_clips","args":{}}]</actions>', 'Started.'],
      advances: [{ continue: true }, { continue: false }] })
    const result = await h.run()
    expect(h.rejected()).toBe(1)
    expect(h.offeredTools).toEqual([true, false, false])
    expect(h.systems[1]).toContain('## Tools')
    expect(h.steps[0]).toEqual({ text: 'Generating.', calls: [{ name: 'generate_clips', args: {} }] })
    expect(result.parts[0]).toEqual({ type: 'text', text: 'Generating.\n\nStarted.' })
  })

  test('a native step that fails inside the stream before saying anything is repeated in the envelope, and the tools become a suspect', async () => {
    const h = harness({ native: true, replies: [{ streamed: "Invalid 'tools[13].name': string does not match pattern." }, 'Generating.\n<actions>[{"tool":"generate_clips","args":{}}]</actions>', 'Started.'],
      advances: [{ continue: true }, { continue: false }] })
    const result = await h.run()
    // The rest of the run stays on the envelope.
    expect(h.offeredTools).toEqual([true, false, false])
    // One failure that the envelope got past may be a passing outage: the route is not sent back,
    // a probe (or a repeat) decides.
    expect(h.rejected()).toBe(0)
    expect(h.suspected()).toBe(1)
    expect(h.steps[0]).toEqual({ text: 'Generating.', calls: [{ name: 'generate_clips', args: {} }] })
    expect(result.parts[0]).toEqual({ type: 'text', text: 'Generating.\n\nStarted.' })
  })

  test('a native request the SDK refused to build goes again in the envelope, and no route becomes a suspect', async () => {
    const h = harness({ native: true, replies: [new MissingToolResultsError({ toolCallIds: ['call_1'] }), 'Generating.\n<actions>[{"tool":"generate_clips","args":{}}]</actions>', 'Started.'],
      advances: [{ continue: true }, { continue: false }] })
    await h.run()
    expect(h.offeredTools).toEqual([true, false, false])
    expect(h.rejected()).toBe(0)
    expect(h.suspected()).toBe(0)
    expect(h.steps[0]).toEqual({ text: 'Generating.', calls: [{ name: 'generate_clips', args: {} }] })
  })

  test('a relay that said it is overloaded after a blank does not end the turn: the step is taken again', async () => {
    const h = harness({ native: true, replies: [{ streamed: 'Our servers are currently overloaded. Please try again later.' }, 'Generating.\n<actions>[{"tool":"generate_clips","args":{}}]</actions>', 'Started.'],
      advances: [{ continue: true }, { continue: false }] })
    const result = await h.run()
    expect(h.rejected()).toBe(0)
    expect(h.steps[0]).toEqual({ text: 'Generating.', calls: [{ name: 'generate_clips', args: {} }] })
    expect(result.parts[0]).toEqual({ type: 'text', text: 'Generating.\n\nStarted.' })
  })

  test('when the envelope fails too, the failure is the provider\'s and the route keeps native tools', async () => {
    const h = harness({ native: true, replies: [{ streamed: 'Upstream service temporarily unavailable' }, { streamed: 'Upstream service temporarily unavailable' }], advances: [] })
    await expect(h.run()).rejects.toBeDefined()
    expect(h.offeredTools).toEqual([true, false])
    expect(h.rejected()).toBe(0)
    expect(h.suspected()).toBe(0)
  })

  test('a failure that is not the tools\' (a rejected key) is not repeated in the envelope', async () => {
    const unauthorized = new APICallError({ message: 'Incorrect API key provided', url: 'https://relay.example/v1/chat/completions', requestBodyValues: {}, statusCode: 401,
      responseBody: JSON.stringify({ error: { message: 'Incorrect API key provided' } }) })
    const h = harness({ native: true, replies: [unauthorized], advances: [] })
    await expect(h.run()).rejects.toBeDefined()
    expect(h.offeredTools).toEqual([true])
    expect(h.rejected()).toBe(0)
  })

  test('the answer to a reminder stays hidden unless it calls a tool', async () => {
    const quiet = harness({ native: false, replies: ['Starting the clips now.', 'Nothing to do.'],
      advances: [{ continue: true, holdText: true }, { continue: false }] })
    const silent = await quiet.run()
    expect(quiet.deltas.join('')).toBe('Starting the clips now.')
    expect(silent.parts[0]).toEqual({ type: 'text', text: 'Starting the clips now.' })
    expect(quiet.steps[1]?.text).toBe('Nothing to do.')

    const acting = harness({ native: false, replies: ['Starting the clips now.', 'Submitting.\n<actions>[{"tool":"generate_clips","args":{}}]</actions>'],
      advances: [{ continue: true, holdText: true }, { continue: false }] })
    const acted = await acting.run()
    expect(acting.steps[1]?.calls).toEqual([{ name: 'generate_clips', args: {} }])
    expect(acted.parts[0]).toEqual({ type: 'text', text: 'Starting the clips now.\n\nSubmitting.' })
  })

  test('a route that learns native tools during a run uses them from the next step', async () => {
    const h = harness({ native: false, learns: true, replies: ['Reading.\n<actions>[{"tool":"generate_clips","args":{}}]</actions>', 'Done.'],
      advances: [{ continue: true }, { continue: false }] })
    await h.run()
    expect(h.offeredTools).toEqual([false, true])
    expect(h.systems[0]).toContain('<actions>')
    expect(h.systems[1]).not.toContain('<actions>')
    expect(h.steps[1]?.native).toBe(true)
  })

  test('a passage sent twice in a row is kept once, in the reply and in the step', async () => {
    const said = '我先拆解这段参考视频，确认它的时长、画幅和镜头结构。'
    const h = harness({ native: false, replies: [`${said}${said}\n<actions>[{"tool":"generate_clips","args":{}}]</actions>`], advances: [{ continue: false }] })
    const result = await h.run()
    expect(h.steps[0]).toEqual({ text: said, calls: [{ name: 'generate_clips', args: {} }], repeatCollapsed: true })
    expect(result.parts[0]).toEqual({ type: 'text', text: said })
  })

  test('an envelope reply without a block, where the work expects action, gets its block in the same step', async () => {
    const h = harness({ native: false, expects: ['Your reply above has no <actions> block. Answer with only the block.'],
      replies: ['Setting the style now. **actions** Need proper block.', '<actions>[{"tool":"generate_clips","args":{}}]</actions>', 'Started.'],
      advances: [{ continue: true }, { continue: false }] })
    const result = await h.run()
    // One step: the reply as the person read it, with the calls the completion gave.
    expect(h.steps[0]).toEqual({ text: 'Setting the style now.', calls: [{ name: 'generate_clips', args: {} }], completion: 'completed' })
    // The completion saw the reply and the request, and its own answer never reached the person.
    expect(h.prompts[1]).toContain('Setting the style now.')
    expect(h.prompts[1]).toContain('Answer with only the block.')
    expect(h.prompts[1]).not.toContain('Need proper block')
    expect(h.deltas.join('')).not.toContain('Need proper block')
    expect(result.parts[0]).toEqual({ type: 'text', text: 'Setting the style now.\n\nStarted.' })
    // Every reply without a block is asked about; the owner said the second one may stop there.
    expect(h.asked()).toBe(2)
    expect(h.steps[1]).toEqual({ text: 'Started.', calls: [] })
  })

  test('an empty block declines, and a reply where the work expects nothing is not asked again', async () => {
    const declined = harness({ native: false, expects: ['Answer with only the block.'], replies: ['Which length do you want?', '<actions>[]</actions>'], advances: [{ continue: false }] })
    await declined.run()
    expect(declined.steps[0]).toEqual({ text: 'Which length do you want?', calls: [], completion: 'declined' })

    const quiet = harness({ native: false, expects: [undefined], replies: ['A 30 second ad has five shots.'], advances: [{ continue: false }] })
    await quiet.run()
    expect(quiet.steps[0]).toEqual({ text: 'A 30 second ad has five shots.', calls: [] })
    expect(quiet.prompts).toHaveLength(1)
  })

  test('replies that called something are never asked for a call', async () => {
    const native = harness({ native: true, expects: ['Call the tool.'], replies: [], advances: [{ continue: false }], toolReply: () => ({ stream: simulateReadableStream({ chunks: [
      { type: 'tool-call' as const, toolCallId: 'call_1', toolName: 'generate_clips', input: '{}' },
      { type: 'finish' as const, finishReason: { raw: 'tool_calls', unified: 'tool-calls' as const }, usage },
    ], initialDelayInMs: null, chunkDelayInMs: null }) }) })
    await native.run()
    expect(native.asked()).toBe(0)
    const acting = harness({ native: false, expects: ['Answer with only the block.'], replies: ['Go.\n<actions>[{"tool":"generate_clips","args":{}}]</actions>'], advances: [{ continue: false }] })
    await acting.run()
    expect(acting.asked()).toBe(0)
  })

  test('in a task, a native reply that called nothing gets its call in the same step, insisted on', async () => {
    const call = { stream: simulateReadableStream({ chunks: [
      { type: 'tool-call' as const, toolCallId: 'call_9', toolName: 'generate_clips', input: '{}' },
      { type: 'finish' as const, finishReason: { raw: 'tool_calls', unified: 'tool-calls' as const }, usage },
    ], initialDelayInMs: null, chunkDelayInMs: null }) }
    let insisted = false
    const h = harness({ native: true, expects: [{ request: 'Call the tool for the next step now.', mustAct: true }],
      replies: ['I will generate the clips now.'], advances: [{ continue: false }],
      toolReply: request => (request.toolChoice as { type?: string } | undefined)?.type === 'required' && !insisted ? (insisted = true, call) : undefined })
    await h.run()
    expect(h.protocols).toEqual(['native'])
    expect(h.choices).toEqual(['auto', 'required'])
    expect(h.steps[0]).toEqual({ text: 'I will generate the clips now.', calls: [{ id: 'call_9', name: 'generate_clips', args: {} }], native: true, completion: 'completed' })
  })

  test('a native conversation reply is not insisted on, and a provider that refuses to insist leaves the reply as it was', async () => {
    const conversation = harness({ native: true, expects: [{ request: 'Call the tool.', mustAct: false }], replies: ['Five shots is typical.'], advances: [{ continue: false }] })
    await conversation.run()
    expect(conversation.choices).toEqual(['auto'])
    expect(conversation.steps[0]).toEqual({ text: 'Five shots is typical.', calls: [], native: true })

    const refusing = new APICallError({ message: "tool_choice 'required' is not supported", url: 'https://relay.example/v1/chat/completions',
      requestBodyValues: {}, statusCode: 400, responseBody: JSON.stringify({ error: { message: "tool_choice 'required' is not supported", param: 'tool_choice' } }) })
    const h = harness({ native: true, expects: [{ request: 'Call the tool.', mustAct: true }], replies: ['Working on it.', refusing], advances: [{ continue: false }] })
    await h.run()
    expect(h.steps[0]).toEqual({ text: 'Working on it.', calls: [], native: true })
    // Refusing to insist on a call is no refusal of tools: the route keeps them.
    expect(h.rejected()).toBe(0)
  })

  test('native arguments the provider could not parse are repaired like the envelope\'s', async () => {
    const h = harness({ native: true, replies: [], advances: [{ continue: false }], toolReply: () => ({ stream: simulateReadableStream({ chunks: [
      { type: 'tool-call' as const, toolCallId: 'call_1', toolName: 'generate_clips', input: '{"count": 2,}' },
      { type: 'finish' as const, finishReason: { raw: 'tool_calls', unified: 'tool-calls' as const }, usage },
    ], initialDelayInMs: null, chunkDelayInMs: null }) }) })
    await h.run()
    expect(h.steps[0]).toEqual({ text: '', calls: [{ id: 'call_1', name: 'generate_clips', args: { count: 2 } }], native: true, repaired: true })
  })

  test('a native reply that ended for tool calls but carried none is a reply that called nothing, not a broken stream', async () => {
    const h = harness({ native: true, replies: [], advances: [{ continue: false }], toolReply: () => ({ stream: simulateReadableStream({ chunks: [
      { type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: 'Calling it.' }, { type: 'text-end' as const, id: 't' },
      { type: 'finish' as const, finishReason: { raw: 'tool_calls', unified: 'tool-calls' as const }, usage },
    ], initialDelayInMs: null, chunkDelayInMs: null }) }) })
    await h.run()
    expect(h.steps[0]).toEqual({ text: 'Calling it.', calls: [], native: true })
  })

  test('in native mode text that looks like an envelope runs nothing and is shown as written', async () => {
    const h = harness({ native: true, replies: ['Example: <actions>[{"tool":"generate_clips","args":{}}]</actions>'], advances: [{ continue: false }] })
    await h.run()
    expect(h.steps[0]).toEqual({ text: 'Example: <actions>[{"tool":"generate_clips","args":{}}]</actions>', calls: [], native: true })
  })
})
