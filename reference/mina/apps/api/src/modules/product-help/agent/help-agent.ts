/**
 * One help turn: the model gets the facts, a first set of sections, and two
 * read-only tools, and decides everything else itself. The only limits are
 * the fault guards every model call has (liveness, a step ceiling).
 */
import { jsonSchema, streamText, tool, type ModelMessage, type UserContent } from 'ai'
import { HelpAreaSchema, HelpLocaleSchema, type HelpActivity, type HelpArea, type HelpContext, type HelpLocale, type HelpProgress, type HelpRetrieval } from '@mina/contracts/modules/product-help'

import { isToolCallingRejection, type ProbeToolSpec } from '../../../lib/ai/tool-calling'
import type { HelpContentSnapshot, SnapshotSection } from '../content/snapshot'
import type { HelpAnswerModel } from '../ports'
import type { HelpRetriever } from '../retrieval/retriever'
import { prefetchBlock, sectionBlock, systemPrompt, turnFacts } from './prompt'

/** A fault guard, not a budget: a turn that searches this often is stuck. */
const MAX_STEPS = 24
const PREFETCH = 4

export interface HelpTurnInput {
  content: HelpContentSnapshot
  model: HelpAnswerModel
  context: HelpContext
  /** Earlier turns, already in model form (with a compaction summary first when there is one). */
  history: ModelMessage[]
  text: string
  /** The images to show the model (none when it cannot see them). */
  images: ReadonlyArray<{ bytes: Uint8Array; mimeType: string }>
  /** How many images the person attached, whether or not the model can see them. */
  imagesAttached: number
  /** Who pays for query embeddings. */
  payer: { accountId: string; callId: () => string } | undefined
  retriever: HelpRetriever
  signal: AbortSignal
  onText(delta: string): void | Promise<void>
  onActivity(activity: HelpActivity): void | Promise<void>
  onProgress?(phase: HelpProgress): void | Promise<void>
}

export interface HelpTurnResult {
  text: string
  /** Every section the model saw this turn, so its citations can be resolved. */
  seen: Map<string, SnapshotSection>
  activities: HelpActivity[]
  retrieval: HelpRetrieval
  inputTokens: number
  outputTokens: number
}

const TOOL_SPECS: ProbeToolSpec[] = [
  {
    name: 'search_help',
    description: 'Search Mina\'s help documents. Returns whole sections with their ids.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for, in any wording.' },
        area: { type: 'string', enum: HelpAreaSchema.options, description: 'Prefer sections about this part of Mina.' },
        locale: { type: 'string', enum: HelpLocaleSchema.options, description: 'Document language; defaults to the person\'s.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_article',
    description: 'Read one whole help article by its key.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        locale: { type: 'string', enum: HelpLocaleSchema.options },
      },
      required: ['key'],
      additionalProperties: false,
    },
  },
]

const asLocale = (value: unknown, fallback: HelpLocale): HelpLocale => HelpLocaleSchema.safeParse(value).data ?? fallback
const asArea = (value: unknown): HelpArea | undefined => HelpAreaSchema.safeParse(value).data

export async function runHelpTurn(input: HelpTurnInput): Promise<HelpTurnResult> {
  const { content, context, model } = input
  const seen = new Map<string, SnapshotSection>()
  const activities: HelpActivity[] = []
  const record = async (activity: HelpActivity) => { activities.push(activity); await input.onActivity(activity) }
  const progress = async (phase: HelpProgress) => { await input.onProgress?.(phase) }

  await progress('searching')

  const prefetch = await input.retriever.search(content, {
    query: input.text, locale: context.locale, area: context.area, limit: PREFETCH, payer: input.payer, signal: input.signal,
  })
  for (const section of prefetch.sections) seen.set(section.sectionId, section)

  // The tools only read; each returns whole sections or a whole article.
  const tools = {
    search_help: async (raw: Record<string, unknown>): Promise<string> => {
      const query = typeof raw.query === 'string' ? raw.query : ''
      const area = asArea(raw.area)
      await progress('searching')
      const result = await input.retriever.search(content, {
        query, locale: asLocale(raw.locale, context.locale), area, payer: input.payer, signal: input.signal,
      })
      for (const section of result.sections) seen.set(section.sectionId, section)
      await record({ tool: 'search_help', query, ...(area ? { area } : {}), mode: result.retrieval.mode, sectionIds: result.sections.map(section => section.sectionId) })
      await progress('generating')
      return result.sections.length
        ? `${result.retrieval.mode === 'hybrid' ? 'Matched by meaning and keywords.' : 'Matched by keywords only.'}\n\n${result.sections.map(sectionBlock).join('\n\n')}`
        : 'No section matched.'
    },
    read_article: async (raw: Record<string, unknown>): Promise<string> => {
      const key = typeof raw.key === 'string' ? raw.key : ''
      const locale = asLocale(raw.locale, context.locale)
      await progress('reading')
      const article = content.articles.find(entry => entry.key === key && entry.locale === locale)
        ?? content.articles.find(entry => entry.key === key)
      await record({ tool: 'read_article', key, found: Boolean(article) })
      if (!article) { await progress('generating'); return `No article has the key "${key}".` }
      for (const section of content.sections.values()) {
        if (section.articleKey === article.key && section.locale === article.locale) seen.set(section.sectionId, section)
      }
      const sections = [...content.sections.values()].filter(section => section.articleKey === article.key && section.locale === article.locale)
      await progress('generating')
      return [`Article ${article.key} (${article.locale}): ${article.title}`, article.summary, article.body,
        sections.length ? `Its sections: ${sections.map(section => `${section.sectionId} = ${[section.title, ...section.headingPath].join(' › ')}`).join('; ')}` : '']
        .filter(Boolean).join('\n\n')
    },
  }

  const userContent: UserContent = [
    { type: 'text', text: [
      turnFacts({ context, retrieval: prefetch.retrieval, images: input.imagesAttached, readsImages: model.readsImages, published: Boolean(content.releaseId || content.articles.length) }),
      prefetchBlock(prefetch.sections),
      `The person's message:\n${input.text}`,
    ].join('\n\n') },
    ...(model.readsImages ? input.images.map(image => ({ type: 'image' as const, image: image.bytes, mediaType: image.mimeType })) : []),
  ]
  const messages: ModelMessage[] = [...input.history, { role: 'user', content: userContent }]

  model.learnToolCalling(TOOL_SPECS)
  await progress('generating')
  let usage = { inputTokens: 0, outputTokens: 0 }
  let text = ''
  if (model.toolCalling()) {
    try {
      const native = await runNative(input, messages, tools, delta => { text += delta; return input.onText(delta) })
      usage = native
      return { text, seen, activities, retrieval: prefetch.retrieval, ...usage }
    } catch (error) {
      // The provider said it takes no tools, before anything was said: the envelope takes over.
      if (text || !isToolCallingRejection(error)) throw error
      model.rejectToolCalling()
    }
  }
  usage = await runEnvelope(input, messages, tools, delta => { text += delta; return input.onText(delta) })
  return { text: text.trim(), seen, activities, retrieval: prefetch.retrieval, ...usage }
}

type Tools = Record<'search_help' | 'read_article', (raw: Record<string, unknown>) => Promise<string>>

async function runNative(input: HelpTurnInput, messages: ModelMessage[], tools: Tools, emit: (delta: string) => void | Promise<void>) {
  return input.model.admit(input.signal, async signal => {
    const result = streamText({
      model: input.model.create(),
      system: systemPrompt(input.content, input.context.locale, false),
      messages,
      tools: Object.fromEntries(TOOL_SPECS.map(spec => [spec.name, tool({
        description: spec.description,
        inputSchema: jsonSchema<Record<string, unknown>>(spec.inputSchema as Parameters<typeof jsonSchema>[0]),
        execute: (raw: Record<string, unknown>) => tools[spec.name as keyof Tools](raw ?? {}),
      })])),
      stopWhen: ({ steps }) => steps.length >= MAX_STEPS,
      abortSignal: signal,
      maxRetries: 0,
      // Failures arrive in the stream and are handled there.
      onError: () => undefined,
      ...(input.model.maxOutputTokens ? { maxOutputTokens: input.model.maxOutputTokens } : {}),
    })
    let failure: unknown
    for await (const part of result.fullStream) {
      if (part.type === 'text-delta' && part.text) await emit(part.text)
      else if (part.type === 'error') failure = part.error
    }
    if (failure !== undefined) throw failure
    const total = await result.totalUsage
    return { inputTokens: total.inputTokens ?? 0, outputTokens: total.outputTokens ?? 0 }
  })
}

const ENVELOPE = /<tool>\s*([\s\S]*?)\s*<\/tool>/
const OPEN = '<tool>'

/** Holds back text that could be the start of an envelope, so a tool call is never shown as words. */
class EnvelopeFilter {
  #pending = ''
  #inside = false
  constructor(private readonly emit: (delta: string) => void | Promise<void>) {}
  async push(delta: string): Promise<void> {
    if (this.#inside) return
    this.#pending += delta
    const at = this.#pending.indexOf(OPEN)
    if (at >= 0) {
      await this.#out(this.#pending.slice(0, at))
      this.#pending = ''
      this.#inside = true
      return
    }
    // Keep back only a tail that could still grow into "<tool>".
    let keep = 0
    for (let n = Math.min(OPEN.length - 1, this.#pending.length); n > 0; n--) {
      if (OPEN.startsWith(this.#pending.slice(-n))) { keep = n; break }
    }
    await this.#out(this.#pending.slice(0, this.#pending.length - keep))
    this.#pending = this.#pending.slice(this.#pending.length - keep)
  }
  async end(): Promise<void> { if (!this.#inside) await this.#out(this.#pending); this.#pending = '' }
  async #out(text: string) { if (text) await this.emit(text) }
}

async function runEnvelope(input: HelpTurnInput, messages: ModelMessage[], tools: Tools, emit: (delta: string) => void | Promise<void>) {
  const usage = { inputTokens: 0, outputTokens: 0 }
  const conversation = [...messages]
  for (let step = 0; step < MAX_STEPS; step++) {
    const filter = new EnvelopeFilter(emit)
    const said = await input.model.admit(input.signal, async signal => {
      const result = streamText({
        model: input.model.create(),
        system: systemPrompt(input.content, input.context.locale, true),
        messages: conversation,
        abortSignal: signal,
        maxRetries: 0,
        onError: () => undefined,
        ...(input.model.maxOutputTokens ? { maxOutputTokens: input.model.maxOutputTokens } : {}),
      })
      let full = ''
      let failure: unknown
      for await (const part of result.fullStream) {
        if (part.type === 'text-delta' && part.text) { full += part.text; await filter.push(part.text) }
        else if (part.type === 'error') failure = part.error
      }
      if (failure !== undefined) throw failure
      await filter.end()
      const total = await result.totalUsage
      usage.inputTokens += total.inputTokens ?? 0
      usage.outputTokens += total.outputTokens ?? 0
      return full
    })
    if (!said.includes(OPEN)) return usage
    const call = parseEnvelope(said)
    // A tool line that cannot be read is reported back as it is; the model decides what to do.
    const output = call ? `Result of ${call.name}:\n\n${await tools[call.name](call.input)}`
      : 'The tool line could not be read: it must be one JSON object with "name" (search_help or read_article) and "input", between <tool> and </tool>.'
    conversation.push({ role: 'assistant', content: said }, { role: 'user', content: output })
  }
  return usage
}

function parseEnvelope(text: string): { name: keyof Tools; input: Record<string, unknown> } | undefined {
  const match = ENVELOPE.exec(text)
  if (!match) return undefined
  try {
    const parsed = JSON.parse(match[1]!) as { name?: unknown; input?: unknown; arguments?: unknown }
    const name = parsed.name === 'search_help' || parsed.name === 'read_article' ? parsed.name : undefined
    const args = (parsed.input ?? parsed.arguments) as Record<string, unknown> | undefined
    return name ? { name, input: args && typeof args === 'object' ? args : {} } : undefined
  } catch { return undefined }
}

export const __testing = { EnvelopeFilter, parseEnvelope }
