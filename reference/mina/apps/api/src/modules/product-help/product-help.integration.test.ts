import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { HelpMessage, HelpStreamEvent } from '@mina/contracts/modules/product-help'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'

import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { AuthActor } from '../accounts/auth-context'
import { importHelpArticles, parseHelpArticleFile } from './content/article-files'
import { HelpContentService } from './content/content.service'
import { HelpContentStore } from './content/snapshot'
import { HelpRepository } from './help.repository'
import { HelpService } from './help.service'
import { HelpEmbeddingRefusedError, HelpModelUnavailableError, type HelpAnswerModel, type HelpEmbedding, type HelpModelAccess } from './ports'
import { HelpIndexService } from './retrieval/index.service'
import { HelpRetriever } from './retrieval/retriever'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `product_help_${crypto.randomUUID().replaceAll('-', '')}`
const admin: AuthActor = { userId: 'u_admin', accountId: 'a_admin', role: 'admin' }
const operator: AuthActor = { userId: 'u_operator', accountId: 'a_operator', role: 'operator' }
const member: AuthActor = { userId: 'u_member', accountId: 'a_member', role: 'user' }
const HELP_TABLES = ['help_articles', 'help_article_revisions', 'help_settings_revisions', 'help_embedding_spaces', 'help_vector_settings', 'help_releases',
  'help_active_release', 'help_sections', 'help_embeddings', 'help_index_builds', 'help_conversations', 'help_messages', 'help_compactions', 'help_feedback', 'help_model_calls']

const usage = { inputTokens: { cacheRead: undefined, cacheWrite: undefined, noCache: 7, total: 7 }, outputTokens: { reasoning: undefined, text: 3, total: 3 } }
const textReply = (text: string) => ({ stream: simulateReadableStream({ chunks: [
  { type: 'stream-start' as const, warnings: [] },
  { type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: text }, { type: 'text-end' as const, id: 't' },
  { type: 'finish' as const, finishReason: { raw: 'stop', unified: 'stop' } as const, usage },
], initialDelayInMs: null, chunkDelayInMs: null }) })

/** A deterministic embedder: a vector per text from its characters; counts every text it is given. */
class FakeEmbedding implements HelpEmbedding {
  enabled = true
  failing = false
  credits = true
  embedded: string[] = []
  queries = 0
  async platformEnabled() { return this.enabled }
  async models() { return ['embed-a', 'embed-b'] }
  async serves(model: string) { return model.startsWith('embed-') }
  async embed(input: Parameters<HelpEmbedding['embed']>[0]) {
    if (!this.enabled) throw new HelpEmbeddingRefusedError('platform_off')
    if (input.payer && !this.credits) throw new HelpEmbeddingRefusedError('insufficient_credits')
    if (this.failing) throw new HelpEmbeddingRefusedError('embedding_failed')
    if (input.payer) this.queries += 1
    else this.embedded.push(...input.texts)
    return { vectors: input.texts.map(text => vectorOf(text, input.dimensions)), inputTokens: 3, ...(input.payer ? { chargedCredits: 0.01 } : {}) }
  }
}
const vectorOf = (text: string, dimensions: number) => {
  const vector = new Array<number>(dimensions).fill(0.001)
  for (const char of text) vector[char.codePointAt(0)! % dimensions]! += 1
  return vector
}

const collect = async (events: AsyncIterable<HelpStreamEvent>) => { const all: HelpStreamEvent[] = []; for await (const event of events) all.push(event); return all }
const done = (events: HelpStreamEvent[]) => (events.find(event => event.type === 'done') as { message: HelpMessage } | undefined)?.message

describe.skipIf(!databaseUrl)('help assistant with isolated PostgreSQL', () => {
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let repository: HelpRepository, store: HelpContentStore, index: HelpIndexService, content: HelpContentService, retriever: HelpRetriever, help: HelpService
  const embedding = new FakeEmbedding()
  let modelAvailable = true
  let clock = Date.now()
  let reply = '去 AI 连接里添加密钥 [[source:__S__]] [[go:account.ai_credentials]]'
  const settled: Array<{ inputTokens: number; outputTokens: number }> = []
  const models: HelpModelAccess = {
    async resolve() {
      if (!modelAvailable) throw new HelpModelUnavailableError({ code: 'MEMBERSHIP_REQUIRED', messageKey: 'api_error_membership_required' })
      const model = new MockLanguageModelV3({ doStream: async () => textReply(reply) })
      const bound: HelpAnswerModel = {
        credentialSource: 'system', modelId: 'answer-model', providerName: 'mina-ai', create: () => model,
        toolCalling: () => false, learnToolCalling: () => undefined, rejectToolCalling: () => undefined, readsImages: false,
        contextWindowTokens: undefined, maxOutputTokens: undefined, admit: (signal, run) => run(signal),
      }
      return bound
    },
    async settle(input) { settled.push({ inputTokens: input.inputTokens, outputTokens: input.outputTokens }); return { chargedCredits: 1 } },
    describe: error => ({ code: error instanceof Error ? error.message : 'UNKNOWN' }),
    platformModels: async () => ['answer-model'],
  }

  beforeAll(async () => {
    control = postgres(databaseUrl!, { max: 1, prepare: false, onnotice() {} })
    await control.unsafe(`CREATE SCHEMA "${scope}"`)
    const url = new URL(databaseUrl!); url.searchParams.set('search_path', scope)
    client = postgres(url.toString(), { max: 5, prepare: false, onnotice() {} })
    await createSchemaTables(client, ['users', 'accounts', ...HELP_TABLES])
    for (const actor of [admin, operator, member]) {
      await client`INSERT INTO users(id,email,role) VALUES (${actor.userId},${`${actor.userId}@example.test`},${actor.role})`
      await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES (${actor.accountId}, ${actor.userId}, 'A', ${actor.accountId})`
    }
    db = drizzle({ client }) as unknown as MinaDbClient
    repository = new HelpRepository(db)
    store = new HelpContentStore(repository)
    index = new HelpIndexService(repository, store, embedding)
    retriever = new HelpRetriever(repository, embedding, undefined, () => clock)
    content = new HelpContentService(repository, store, index, models)
    help = new HelpService(repository, store, retriever, models, { assertAllowed: async () => undefined }, { readImage: async () => { throw new Error('no images here') } })
  })
  afterAll(async () => {
    if (client) await client.end()
    if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await control.end() }
  })

  const drainBuilds = async () => { while (await index.advance()) { /* one build per step */ } }

  test('articles are revised per locale; an unchanged save is not a version and a stale one is refused', async () => {
    await expect(content.createArticle(member, 'ai-setup')).rejects.toMatchObject({ status: 403 })
    const article = await content.createArticle(operator, 'ai-setup')
    await expect(content.createArticle(operator, 'ai-setup')).rejects.toMatchObject({ code: 'HELP_ARTICLE_KEY_TAKEN' })
    const body = '# 自有密钥\n在 设置 → AI 连接 里添加你自己的 API 密钥。\n\n# 平台 AI\n平台 AI 开着时按积分计费。'
    const saved = await content.saveRevision(operator, article.id, { locale: 'zh-Hans', title: '配置 AI', summary: '密钥与平台', body, areas: ['account.ai_credentials'], baseVersion: 0 })
    expect(saved.revisions[0]!.version).toBe(1)
    expect((await content.saveRevision(operator, article.id, { locale: 'zh-Hans', title: '配置 AI', summary: '密钥与平台', body, areas: ['account.ai_credentials'], baseVersion: 1 })).revisions[0]!.version).toBe(1)
    await expect(content.saveRevision(operator, article.id, { locale: 'zh-Hans', title: 'x', summary: '', body: 'y', areas: [], baseVersion: 0 })).rejects.toMatchObject({ code: 'HELP_EDIT_CONFLICT' })
    expect(saved.unpublishedLocales).toEqual(['zh-Hans'])
  })

  test('settings belong to administrators; operators publish', async () => {
    await expect(content.saveSettings(operator, { prompts: {}, suggestions: {}, baseVersion: 0 })).rejects.toMatchObject({ status: 403 })
    await expect(content.saveSettings(admin, { prompts: {}, suggestions: {}, recommendedModel: 'not-offered', baseVersion: 0 })).rejects.toMatchObject({ code: 'HELP_MODEL_NOT_OFFERED' })
    const settings = await content.saveSettings(admin, { prompts: { 'zh-Hans': '你是 Mina 的帮助。' }, suggestions: { 'zh-Hans:canvas': ['怎么改节点提示词？'] }, recommendedModel: 'answer-model', baseVersion: 0 })
    expect(settings).toMatchObject({ version: 1, published: false })
  })

  test('before anything is published, a question still gets an answer and the page says nothing is published', async () => {
    const events = await collect(await help.send(member, { parts: [{ type: 'text', text: '怎么添加密钥' }], context: { area: 'account.ai_credentials', locale: 'zh-Hans' } }))
    expect(events[0]).toMatchObject({ type: 'conversation' })
    expect(events.filter(event => event.type === 'progress').map(event => event.phase)).toEqual(['preparing', 'connecting', 'preparing', 'searching', 'generating'])
    expect(done(events)).toMatchObject({ status: 'complete', mode: 'agent' })
  })

  test('publishing freezes a release; a conflicting publish is refused; rollback only moves the pointer', async () => {
    const first = await content.publish(operator, 0)
    expect(first.releases).toHaveLength(1)
    expect(first.pending).toEqual([])
    expect(first.settingsChanged).toBe(false)
    await expect(content.publish(operator, 0)).rejects.toMatchObject({ code: 'HELP_RELEASE_CONFLICT' })
    const [article] = await content.listArticles(operator)
    await content.saveRevision(operator, article!.id, { locale: 'zh-Hans', title: '配置 AI', summary: '密钥与平台', body: '# 自有密钥\n换了说法：在 AI 连接页添加密钥。\n\n# 平台 AI\n平台 AI 开着时按积分计费。', areas: ['account.ai_credentials'], baseVersion: 1 })
    expect((await content.releases(operator)).pending).toEqual([{ articleKey: 'ai-setup', locale: 'zh-Hans', title: '配置 AI', change: 'changed' }])
    const second = await content.publish(operator, first.activeRevision)
    expect(second.releases.map(release => release.active)).toEqual([true, false])
    const firstId = second.releases[1]!.id
    const sectionsBefore = await repository.sections(firstId)
    const rolledBack = await content.activate(operator, firstId, second.activeRevision)
    expect(rolledBack.releases.find(release => release.id === firstId)?.active).toBe(true)
    expect(await repository.sections(firstId)).toEqual(sectionsBefore)
    await content.activate(operator, second.releases[0]!.id, rolledBack.activeRevision)
  })

  test('vectors: a new space is built before it takes over, and unchanged sections are not embedded again', async () => {
    await expect(index.save(operator, { embeddingModel: 'embed-a', dimensions: 16, expectedRevision: 0 })).rejects.toMatchObject({ status: 403 })
    await expect(index.save(admin, { embeddingModel: 'other', dimensions: 16, expectedRevision: 0 })).rejects.toMatchObject({ code: 'HELP_EMBEDDING_MODEL_UNAVAILABLE' })
    const configured = await index.save(admin, { embeddingModel: 'embed-a', dimensions: 16, expectedRevision: 0 })
    expect(configured.activeSpace).toBeUndefined()
    expect(configured.pendingSpace?.model).toBe('embed-a')
    const active = (await store.active())!
    expect((await retriever.health(active))).toEqual({ mode: 'lexical', reason: 'not_configured' })
    await drainBuilds()
    const built = await index.view(admin)
    expect(built.activeSpace?.model).toBe('embed-a')
    expect(built.pendingSpace).toBeUndefined()
    expect(await retriever.health(active)).toEqual({ mode: 'hybrid' })
    const firstRun = embedding.embedded.length
    expect(firstRun).toBe(active.sections.size)

    // A rollback to the first release: its sections that did not change are already embedded.
    const releases = await content.releases(operator)
    await content.activate(operator, releases.releases[1]!.id, releases.activeRevision)
    await drainBuilds()
    expect(embedding.embedded.length - firstRun).toBe(1)
    const back = await content.releases(operator)
    await content.activate(operator, back.releases[0]!.id, back.activeRevision)

    // Switching model: queries stay on the old space until the new one is ready.
    const switching = await index.save(admin, { embeddingModel: 'embed-b', dimensions: 16, expectedRevision: built.revision })
    expect(switching.activeSpace?.model).toBe('embed-a')
    expect(switching.pendingSpace?.model).toBe('embed-b')
    expect(await retriever.health(active)).toEqual({ mode: 'hybrid' })
    await drainBuilds()
    expect((await index.view(admin)).activeSpace?.model).toBe('embed-b')
  })

  test('every missing layer falls back to keyword search and says why', async () => {
    const active = (await store.active())!
    const ask = () => retriever.search(active, { query: '密钥', locale: 'zh-Hans', payer: { accountId: member.accountId, callId: () => `call_${crypto.randomUUID()}` }, signal: new AbortController().signal })
    expect((await ask()).retrieval).toEqual({ mode: 'hybrid' })
    embedding.credits = false
    expect((await ask()).retrieval).toEqual({ mode: 'lexical', reason: 'insufficient_credits' })
    embedding.credits = true
    embedding.failing = true
    expect((await ask()).retrieval).toEqual({ mode: 'lexical', reason: 'embedding_failed' })
    // The vector service failed: the next turns do not wait on it again for a while.
    const queries = embedding.queries
    expect((await ask()).retrieval).toEqual({ mode: 'lexical', reason: 'backing_off' })
    expect(embedding.queries).toBe(queries)
    embedding.failing = false
    embedding.enabled = false
    const off = await ask()
    expect(off.retrieval).toEqual({ mode: 'lexical', reason: 'platform_off' })
    expect(off.sections.length).toBeGreaterThan(0)
    embedding.enabled = true
    // The back-off ends on its own.
    clock += 11 * 60_000
    expect((await ask()).retrieval).toEqual({ mode: 'hybrid' })
  })

  test('an answer resolves its citations and is saved whole, even when nobody reads the stream', async () => {
    const active = (await store.active())!
    const cited = [...active.sections.values()].find(section => section.body.includes('AI 连接'))!
    reply = `去 AI 连接页添加密钥 [[source:${cited.sectionId}]] [[go:account.ai_credentials]] [[source:made-up]]`
    // The stream is never read: the turn still finishes and saves itself.
    await help.send(member, { parts: [{ type: 'text', text: '怎么添加密钥' }], context: { area: 'account.ai_credentials', locale: 'zh-Hans' } })
    let saved: HelpMessage | undefined
    for (let i = 0; i < 100 && saved?.status !== 'complete'; i++) {
      await Bun.sleep(20)
      const [conversation] = await help.conversations(member)
      saved = (await help.conversation(member, conversation!.id)).messages.at(-1)
    }
    expect(saved?.parts).toEqual([
      { type: 'text', text: '去 AI 连接页添加密钥 ' },
      { type: 'source', section: { sectionId: cited.sectionId, articleKey: 'ai-setup', title: '配置 AI', headingPath: cited.headingPath } },
      { type: 'text', text: ' ' },
      { type: 'go', destination: 'account.ai_credentials' },
      { type: 'text', text: ' [[source:made-up]]' },
    ])
    expect(saved?.retrieval).toEqual({ mode: 'hybrid' })
    expect(settled.at(-1)).toEqual({ inputTokens: 7, outputTokens: 3 })
  })

  test('without a model, the turn is a document search with the same recovery as elsewhere', async () => {
    modelAvailable = false
    const events = await collect(await help.send(member, { parts: [{ type: 'text', text: '平台 AI 怎么计费' }], context: { area: 'general', locale: 'zh-Hans' } }))
    const message = done(events)!
    expect(message).toMatchObject({ mode: 'search', status: 'complete', unavailable: { code: 'MEMBERSHIP_REQUIRED' } })
    const sections = message.parts.find(part => part.type === 'sections')
    expect(sections?.type === 'sections' && sections.sections.some(section => section.body.includes('积分'))).toBe(true)
    expect((await help.bootstrap(member, 'canvas', 'zh-Hans')).answering).toMatchObject({ mode: 'search' })
    modelAvailable = true
    expect(await help.bootstrap(member, 'canvas', 'zh-Hans')).toMatchObject({ answering: { mode: 'agent', model: 'answer-model' }, suggestions: ['怎么改节点提示词？'] })
  })

  test('feedback is on answers only, by their owner; other accounts see nothing', async () => {
    const [conversation] = await help.conversations(member)
    const detail = await help.conversation(member, conversation!.id)
    const answer = detail.messages.findLast(message => message.role === 'assistant')!
    const question = detail.messages.findLast(message => message.role === 'user')!
    await expect(help.feedback(member, question.id, 'down', undefined)).rejects.toMatchObject({ code: 'HELP_FEEDBACK_INVALID' })
    await expect(help.feedback(operator, answer.id, 'down', undefined)).rejects.toMatchObject({ code: 'HELP_NOT_FOUND' })
    await help.feedback(member, answer.id, 'down', '没说清楚')
    expect((await help.conversation(member, conversation!.id)).messages.findLast(message => message.id === answer.id)?.rating).toBe('down')
    await expect(help.conversation(operator, conversation!.id)).rejects.toMatchObject({ code: 'HELP_NOT_FOUND' })
    const view = await content.feedback(operator, 'down')
    expect(view.items[0]).toMatchObject({ messageId: answer.id, note: '没说清楚' })
    expect(view.retrieval.search).toBeGreaterThan(0)
  })

  test('importing article files saves drafts once; importing again changes nothing', async () => {
    const files = [parseHelpArticleFile('---\nkey: imported\ntitle: 导入\nsummary: s\nareas: general\n---\n# 一\n正文', 'zh-Hans', 'imported.md')]
    expect(await importHelpArticles(content, admin, files)).toEqual({ created: 1, saved: 1, unchanged: 0 })
    expect(await importHelpArticles(content, admin, files)).toEqual({ created: 0, saved: 0, unchanged: 1 })
    expect((await content.listArticles(operator)).find(article => article.key === 'imported')?.unpublishedLocales).toEqual(['zh-Hans'])
  })
})
