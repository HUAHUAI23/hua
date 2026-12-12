import { APICallError, jsonSchema, streamText, tool, type LanguageModel } from 'ai'

/**
 * Native tool calling for a route (docs/design/agent-plaza/02 §8). A route earns it with one small
 * probe the first time an agent uses it; until then, and whenever the probe cannot tell, the agent
 * writes its calls in the text envelope. A provider that rejects the `tools` parameter later sends
 * the route back to the envelope.
 */

/**
 * A definitive rejection of the tools parameter: the provider says, in words, that it does not
 * take tools at all. Outages, quota and auth failures are not one, and neither is a request the
 * provider found invalid (a tool's name or schema, a transcript's tool messages): that is about
 * what was sent, not about whether the route takes tools.
 */
export function isToolCallingRejection(error: unknown, depth = 0): boolean {
  // Routing and call-control layers may wrap the provider's error.
  if (!APICallError.isInstance(error)) return depth < 3 && error instanceof Error && error.cause !== undefined && isToolCallingRejection(error.cause, depth + 1)
  if (![400, 404, 422].includes(error.statusCode ?? 0)) return false
  let message = error.message
  try {
    const body = JSON.parse(error.responseBody ?? '{}')
    if (typeof body.error?.message === 'string') message = body.error.message
    message = [message, body.error?.param, body.error?.code].filter(part => typeof part === 'string').join(' ')
  } catch { /* The provider's error message is still available. */ }
  return /\btools?\b|tool[_ ]?choice|tool[_ ]?calls?|function[_ ]?call(?:ing|s)?|\bfunctions\b/i.test(message)
    && /unknown (?:parameter|argument|field)|unrecognized|unsupported|not supported|does not support|doesn't support|not (?:allowed|permitted|available|enabled)|extra (?:inputs|fields)/i.test(message)
}

export type ToolCallingProbeResult = 'supported' | 'unsupported' | 'unknown'

const PROBE_TOOL = 'probe_tool'

/** A tool as the agent offers it, for a probe that sends the same set. */
export interface ProbeToolSpec { name: string; description: string; inputSchema: Record<string, unknown> }

type ProbeOptions = { timeoutMs?: number; maxOutputTokens?: number; tools?: readonly ProbeToolSpec[] }
/** One probe request's outcome; `answered` is a normal reply without the call, `choice_rejected` a refusal of `tool_choice` itself. */
type ProbeOutcome = 'supported' | 'unsupported' | 'unknown' | 'answered' | 'choice_rejected'

/**
 * Whether a route takes native tools, asked with the same tools the agent sends, so a relay that
 * cannot take some tool (a name it mangles, a schema it refuses) fails here rather than in a turn.
 * The first request names the probe tool as the one to call: a route that takes tools must call
 * it, so only a route that dropped the tools answers in words.
 * - The model calls it: supported.
 * - The provider rejects `tools` in words: unsupported.
 * - The forced request is answered in words, and so is a second one leaving the choice to the
 *   model: unsupported (that is what a relay that drops `tools` looks like; one slip is not).
 * - The provider refuses the forced choice itself (some take tools but not `tool_choice`): the
 *   choice is left to the model, twice, as above.
 * - Anything else (timeout, outage, cut-off output, a request the provider found invalid):
 *   unknown, nothing is learned.
 */
export const probeToolCalling = async (model: LanguageModel, options: ProbeOptions = {}): Promise<ToolCallingProbeResult> => {
  const forced = await probeOnce(model, options, 'forced')
  if (forced === 'supported' || forced === 'unsupported' || forced === 'unknown') return forced
  const first = await probeOnce(model, options, 'auto')
  if (first !== 'answered') return first === 'choice_rejected' ? 'unknown' : first
  if (forced === 'answered') return 'unsupported'
  const second = await probeOnce(model, options, 'auto')
  return second === 'answered' ? 'unsupported' : second === 'choice_rejected' ? 'unknown' : second
}

/** A rejection that names `tool_choice` and not the tools: the provider refused the forced choice. */
const isToolChoiceRejection = (error: unknown): boolean => {
  if (!isToolCallingRejection(error)) return false
  let cause: unknown = error
  for (let depth = 0; depth < 3 && !APICallError.isInstance(cause) && cause instanceof Error; depth += 1) cause = cause.cause
  if (!APICallError.isInstance(cause)) return false
  const text = `${cause.message} ${cause.responseBody ?? ''}`
  return /tool[_ ]?choice/i.test(text) && !/\btools\b(?![_ ]?choice)/i.test(text.replace(/tool[_ ]?choice/gi, ''))
}

const probeOnce = async (model: LanguageModel, options: ProbeOptions, choice: 'forced' | 'auto'): Promise<ProbeOutcome> => {
  let streamError: unknown
  try {
    const result = streamText({
      model,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      // Reasoning models spend output tokens before the call; leave room for that.
      maxOutputTokens: options.maxOutputTokens ?? 1_024,
      tools: {
        ...Object.fromEntries((options.tools ?? []).filter(spec => spec.name !== PROBE_TOOL)
          .map(spec => [spec.name, tool({ description: spec.description, inputSchema: jsonSchema(spec.inputSchema) })])),
        [PROBE_TOOL]: tool({ description: 'Echo a fixed value.', inputSchema: jsonSchema({
          type: 'object', properties: { value: { type: 'string', enum: ['probe'] } }, required: ['value'], additionalProperties: false,
        }) }),
      },
      toolChoice: choice === 'forced' ? { type: 'tool', toolName: PROBE_TOOL } : 'auto',
      messages: [{ role: 'user', content: `Call ${PROBE_TOOL} exactly once with value "probe". Write nothing else.` }],
      onError: ({ error }) => { streamError = error },
    })
    for await (const _ of result.textStream) { /* drain */ }
    if (streamError !== undefined) throw streamError
    const [calls, finishReason] = await Promise.all([Promise.resolve(result.toolCalls), Promise.resolve(result.finishReason)])
    if (calls.some(call => call.toolName === PROBE_TOOL)) return 'supported'
    return finishReason === 'stop' ? 'answered' : 'unknown'
  } catch (error) {
    if (choice === 'forced' && isToolChoiceRejection(error)) return 'choice_rejected'
    return isToolCallingRejection(error) ? 'unsupported' : 'unknown'
  }
}

/**
 * Thrown by a model call that offered native tools and failed before saying anything; the caller
 * repeats the step in the text envelope. `definitive`: the provider rejected the `tools` parameter
 * in words, and the route was already sent back to the envelope. Otherwise the failure only may be
 * the tools' (a relay that mangles a name answers with an outage in the stream): the caller sends
 * the route back only if the envelope then gets through.
 */
export class NativeToolCallingRejectedError extends Error {
  /**
   * `routeId`: the route the failed call went to, when the model routes; a suspicion probes only that one.
   * `local`: the SDK refused the native request before sending it, so no route is suspected of anything.
   */
  constructor(readonly failure: unknown, readonly definitive = true, readonly routeId?: string, readonly local = false) {
    super(definitive ? 'The provider rejected native tool calls.' : 'A call with native tools failed before any output.')
    this.name = 'NativeToolCallingRejectedError'
  }
}

/** Failures a native-tools call may owe to its tools; credentials, money, limits and cancellation never do. */
export const NATIVE_TOOLS_SUSPECT_FAILURES: ReadonlySet<string> = new Set([
  'AI_PROVIDER_REQUEST_FAILED', 'AI_PROVIDER_REQUEST_REJECTED', 'AI_PROVIDER_UNAVAILABLE', 'AI_OUTPUT_INTERRUPTED', 'CHAT_ASSISTANT_RESPONSE_FAILED',
])
