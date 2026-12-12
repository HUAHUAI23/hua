import type { FreeChatPackExport } from '@mina/contracts/modules/free-chat'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import { createFreeChatCore, type FreeChatModule } from '../../app/free-chat-composition'
import type { MinaDbClient } from '../../db/client'
import { FakeMediaObjectRepository, FakeObjectStorage } from '../../test/doubles'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { AccountsService } from '../accounts/accounts.service'
import type { GenerateAssistantMessageInput } from '../chat/assistant-responder'
import { InMemoryChatEventBus } from '../chat/chat-event-bus'
import { DrizzleChatRepository } from '../chat/chat.drizzle-repository'
import { ChatService } from '../chat/chat.service'
import { MediaObjectService } from '../media/media-object.service'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `free_chat_runtime_${crypto.randomUUID().replaceAll('-', '')}`
const tables = ['chat_threads', 'chat_messages', 'chat_message_parts', 'chat_message_versions', 'chat_message_attachments', 'chat_run_steps',
  'chat_assistant_runs', 'ai_model_capabilities', 'free_chat_packs', 'free_chat_presets', 'free_chat_preset_revisions', 'free_chat_conversations', 'free_chat_lanes',
  'free_chat_lane_references', 'free_chat_lane_compactions', 'free_chat_outputs', 'free_chat_output_revisions', 'free_chat_settings', 'free_chat_projects']
const text = (value: string) => [{ type: 'text' as const, text: value }]

/**
 * The whole free chat path on a real database with a scripted model: the chat runtime asks free
 * chat for each run's context, and settles compression runs in the completing transaction.
 */
describe.skipIf(!url)('free chat on the chat runtime', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  let chat: ChatService
  let free: FreeChatModule['services']
  let platformDefault: FreeChatPackExport | undefined
  const seen: GenerateAssistantMessageInput[] = []

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 6, onnotice: () => {} })
    await createSchemaTables(client, tables)
    const db = drizzle({ client }) as MinaDbClient
    const core = createFreeChatCore(db, undefined, { freeChatOverride: async () => platformDefault })
    chat = new ChatService(new DrizzleChatRepository(db), new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), {
      fetch: async () => { throw new Error('unused') },
    }), new InMemoryChatEventBus(), {
      isEnabled: () => true,
      streamAssistantMessage: async (input, onDelta) => {
        seen.push(input)
        if (input.conversation?.kind === 'compact') {
          await onDelta({ delta: 'Summary', text: 'Summary' })
          return { status: 'sent', parts: [{ type: 'reference_summary', text: `Summary of ${input.conversation.turns} turns.` }] }
        }
        const last = input.history.at(-1)?.parts.map(part => part.type === 'text' ? part.text : '').join(' ')
        return { status: 'sent', parts: text(`Re: ${last}`) }
      },
    }, { ...core.chatOptions, conversationRunsPerAccount: () => 3 })
    free = core.attach({ runtime: chat, accounts: {} as AccountsService }).services
  })
  afterAll(async () => {
    chat?.stop()
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })

  const lastSeen = () => seen.at(-1)!.conversation!
  const send = async (conversationId: string, laneId: string, body: string, refs: string[] = [], account = 'acct') => {
    await free.messages.send(account, 'user', conversationId, { laneId, parts: [...text(body), ...refs.map(outputId => ({ type: 'output_ref' as const, outputId }))] }, 'en')
    await chat.drain()
  }

  test('lanes keep their own prompts and history, carry references, and settle a starting summary', async () => {
    const pack = (await free.presets.listPacks('acct')).find(pack => pack.source === 'user')
    const writer = await free.presets.createPreset('acct', pack!.id, { name: 'Writer', summary: '', systemPrompt: 'You write.' })
    const critic = await free.presets.createPreset('acct', pack!.id, { name: 'Critic', summary: '', systemPrompt: 'You criticize.' })

    const { item: conversation } = await free.conversations.create('acct', 'user', { presetId: writer.id, message: { parts: text('Write a villain.') } }, 'en')
    await chat.drain()
    const laneOne = conversation.lanes[0]!.id
    expect(lastSeen()).toMatchObject({ kind: 'reply', system: 'You write.' })
    await send(conversation.id, laneOne, 'Make him colder.')
    const reply = lastSeen()
    expect(reply.kind === 'reply' && reply.history.map(message => message.role)).toEqual(['user', 'assistant', 'user'])

    // Collect the first answer and reference it from a new lane on another preset, carrying lane one as a reference.
    const messages = (await chat.listMessages('acct', conversation.id, { limit: 50 })).items
    const output = await free.outputs.collect('acct', 'user', conversation.id, { name: 'Villain', sourceMessageId: messages[1]!.id })
    const laneTwo = await free.lanes.create('acct', 'user', conversation.id, { presetId: critic.id, carry: { mode: 'inherit', sourceLaneId: laneOne } }, 'en')
    expect(laneTwo.references).toHaveLength(1)
    expect(laneTwo.seed).toEqual([])
    await send(conversation.id, laneTwo.id, 'What is wrong with him?', [output.id])
    const critique = lastSeen()
    if (critique.kind !== 'reply') throw new Error('expected a reply')
    expect(critique.system).toBe('You criticize.')
    expect(critique.references[0]).toContain('<reference_transcript source="#1 · Writer" turns="2">')
    expect(critique.references[0]).not.toContain('You write.')
    expect(critique.history).toHaveLength(1)
    expect(critique.history[0]!.parts.map(part => part.type === 'text' ? part.text : '').join('')).toContain('<output name="Villain" revision="1">')

    // A lane that compresses lane one: the summary lands with the run and the lane becomes ready.
    const laneThree = await free.lanes.create('acct', 'user', conversation.id, { presetId: writer.id, carry: { mode: 'inherit', sourceLaneId: laneOne },
      compress: { keepRecentTurns: 0, detail: 'brief' } }, 'en')
    expect(laneThree.status).toBe('preparing')
    await chat.drain()
    const settled = (await free.conversations.get('acct', conversation.id)).lanes.find(lane => lane.id === laneThree.id)!
    expect(settled.status).toBe('ready')
    expect(settled.references.map(reference => reference.kind)).toEqual(['summary'])
    await send(conversation.id, laneThree.id, 'Continue.')
    const continued = lastSeen()
    expect(continued.kind === 'reply' && continued.references[0]).toContain('Summary of 2 turns.')
    expect(continued.kind === 'reply' && continued.history.map(message => message.role)).toEqual(['user'])

    // Regenerating the latest answer keeps the earlier one as a version.
    const latest = (await chat.listMessages('acct', conversation.id, { limit: 50 })).items.at(-1)!
    await free.messages.regenerate('acct', 'user', conversation.id, latest.id, undefined, 'en')
    await chat.drain()
    expect((await chat.getMessage('acct', conversation.id, latest.id)).versions).toEqual({ count: 2, selected: 2 })
  })

  test('another conversation\'s output is taken in as a copy that outlives its origin', async () => {
    const { item: origin } = await free.conversations.create('acct3', 'user', { message: { parts: text('Draft a logline.') } }, 'en')
    await chat.drain()
    const answer = (await chat.listMessages('acct3', origin.id, { limit: 10 })).items[1]!
    const villain = await free.outputs.collect('acct3', 'user', origin.id, { name: 'Logline', sourceMessageId: answer.id })
    const { item: other } = await free.conversations.create('acct3', 'user', { message: { parts: text('Hello.') } }, 'en')
    await chat.drain()
    await free.outputs.collect('acct3', 'user', other.id, { name: 'Logline', sourceMessageId: (await chat.listMessages('acct3', other.id, { limit: 10 })).items[1]!.id })
    const lane = other.lanes[0]!.id

    // The picker lists the origin, not this conversation's own outputs.
    expect((await free.outputs.listAccount('acct3', { exclude: other.id, limit: 20 })).map(item => item.id)).toEqual([villain.id])
    expect(await free.outputs.listAccount('acct3', { q: 'log', limit: 20 })).toHaveLength(2)
    // Another account can neither list nor reference it.
    expect(await free.outputs.listAccount('acct4', { limit: 20 })).toEqual([])
    await expect(free.outputs.getAccount('acct4', villain.id)).rejects.toMatchObject({ code: 'FREE_CHAT_OUTPUT_UNAVAILABLE' })

    await send(other.id, lane, 'Use it.', [villain.id], 'acct3')
    const copies = (await free.conversations.get('acct3', other.id)).outputs.filter(output => output.origin)
    expect(copies).toHaveLength(1)
    const copy = copies[0]!
    expect(copy).toMatchObject({ name: 'Logline (2)', revision: 1, origin: { outputId: villain.id, conversationId: origin.id, revision: 1, available: true } })
    const sent = lastSeen()
    if (sent.kind !== 'reply') throw new Error('expected a reply')
    expect(sent.history.at(-1)!.parts.map(part => part.type === 'text' ? part.text : '').join('')).toContain('<output name="Logline (2)" revision="1">')
    // Copies whose origin is live stay out of the picker.
    expect((await free.outputs.listAccount('acct3', { exclude: origin.id, limit: 20 })).map(item => item.name)).toEqual(['Logline'])

    // Referencing the origin again reuses the copy, brought up to the origin's newer revision.
    await free.outputs.update('acct3', origin.id, villain.id, { content: 'A sharper logline.' })
    await send(other.id, lane, 'Again.', [villain.id], 'acct3')
    const refreshed = (await free.conversations.get('acct3', other.id)).outputs.filter(output => output.origin)
    expect(refreshed.map(output => [output.id, output.revision, output.origin?.revision])).toEqual([[copy.id, 2, 2]])

    // Deleting the origin conversation leaves the copy, and what was sent, as they were.
    await free.conversations.remove('acct3', origin.id)
    const after = await free.conversations.get('acct3', other.id)
    expect(after.outputs.find(output => output.id === copy.id)?.origin?.available).toBe(false)
    await expect(free.outputs.getAccount('acct3', villain.id)).rejects.toMatchObject({ code: 'FREE_CHAT_OUTPUT_UNAVAILABLE' })
    await send(other.id, lane, 'Still there?', [copy.id], 'acct3')
    const last = lastSeen()
    expect(last.kind === 'reply' && last.history.at(-1)!.parts.map(part => part.type === 'text' ? part.text : '').join('')).toContain('A sharper logline.')
  })

  test('projects file conversations, rank their outputs first, and leave conversations behind when deleted', async () => {
    const project = await free.projects.create('acct5', 'Pilot')
    const { item: inside } = await free.conversations.create('acct5', 'user', { projectId: project.id, message: { parts: text('Inside.') } }, 'en')
    const { item: outside } = await free.conversations.create('acct5', 'user', { message: { parts: text('Outside.') } }, 'en')
    await chat.drain()
    expect(inside.projectId).toBe(project.id)
    const answerOf = async (id: string) => (await chat.listMessages('acct5', id, { limit: 10 })).items[1]!.id
    const insideOutput = await free.outputs.collect('acct5', 'user', inside.id, { name: 'Inside note', sourceMessageId: await answerOf(inside.id) })
    const outsideOutput = await free.outputs.collect('acct5', 'user', outside.id, { name: 'Outside note', sourceMessageId: await answerOf(outside.id) })
    // The outside one is newer, yet the project's own comes first when the project is named.
    expect((await free.outputs.listAccount('acct5', { limit: 20 })).map(item => item.id)).toEqual([outsideOutput.id, insideOutput.id])
    const ranked = await free.outputs.listAccount('acct5', { project: project.id, limit: 20 })
    expect(ranked.map(item => [item.id, item.projectId])).toEqual([[insideOutput.id, project.id], [outsideOutput.id, undefined]])

    expect((await free.conversations.list('acct5', { limit: 10, projectId: project.id })).items.map(item => item.id)).toEqual([inside.id])
    await free.conversations.update('acct5', outside.id, { projectId: project.id })
    expect((await free.projects.get('acct5', project.id)).conversationCount).toBe(2)
    await expect(free.conversations.update('acct6', outside.id, { projectId: project.id })).rejects.toMatchObject({ code: 'FREE_CHAT_NOT_FOUND' })
    await expect(free.conversations.update('acct5', outside.id, { projectId: 'free_chat_project_missing' })).rejects.toMatchObject({ code: 'FREE_CHAT_PROJECT_NOT_FOUND' })

    await free.projects.remove('acct5', project.id)
    expect(await free.projects.list('acct5')).toEqual([])
    expect((await free.conversations.get('acct5', inside.id)).projectId).toBeUndefined()
    expect((await free.conversations.list('acct5', { limit: 10 })).items).toHaveLength(2)
  })

  test('system presets freeze full content, stay private and follow a newly published default in new lanes', async () => {
    const system = (await free.presets.listPacks('system-account')).find(pack => pack.source === 'system')!
    const chosen = system.presets.find(preset => preset.name === '02短篇小说-起名导语')!
    const original = await free.presets.getPreset('system-account', chosen.id, true)
    const { item } = await free.conversations.create('system-account', 'user', { packId: system.id, presetId: chosen.id }, 'zh-Hans')
    expect(item.packId).toBe(system.id)
    expect(JSON.stringify(item)).not.toContain(original.systemPrompt)
    const first = item.lanes[0]!
    await send(item.id, first.id, 'One', [], 'system-account')
    expect(lastSeen()).toMatchObject({ system: original.systemPrompt, promptSource: 'system' })
    platformDefault = { version: 'mina.free-chat-pack.v1', pack: { name: 'New system', description: '' },
      presets: [{ name: chosen.name, summary: '', systemPrompt: 'New published prompt' }] }
    const published = (await free.presets.listPacks('another-account'))[0]!
    expect(published.name).toBe('New system')
    expect(published.presets).toHaveLength(1)
    await send(item.id, first.id, 'Two', [], 'system-account')
    expect(lastSeen()).toMatchObject({ system: original.systemPrompt, promptSource: 'system' })
    const second = await free.lanes.create('system-account', 'user', item.id, { presetId: chosen.id, carry: { mode: 'none' } }, 'zh-Hans')
    await send(item.id, second.id, 'Three', [], 'system-account')
    expect(lastSeen()).toMatchObject({ system: 'New published prompt', promptSource: 'system' })
    platformDefault = undefined
    await send(item.id, second.id, 'Four', [], 'system-account')
    expect(lastSeen()).toMatchObject({ system: 'New published prompt', promptSource: 'system' })
    expect((await free.presets.listPacks('system-account'))[0]!.presets).toHaveLength(19)
  })

  test('all long system presets survive admission and assembly without an invented context ceiling', async () => {
    const system = (await free.presets.listPacks('long-system-account')).find(pack => pack.source === 'system')!
    for (const name of ['01长篇梗概', '01原文提取动态沙雕通用', '02动态-细纲12.6', '03动态-正文12.6', '03沙雕正文12.5']) {
      const preset = system.presets.find(item => item.name === name)!
      const original = await free.presets.getPreset('long-system-account', preset.id, true)
      const { item } = await free.conversations.create('long-system-account', 'user', { presetId: preset.id, message: { parts: text('你好') } }, 'zh-Hans')
      expect(await free.lanes.preview('long-system-account', item.id, { presetId: preset.id, carry: { mode: 'none' } })).not.toHaveProperty('windowTokens')
      await chat.drain()
      const context = lastSeen()
      expect(context).toMatchObject({ kind: 'reply', system: original.systemPrompt })
      expect(context.report).not.toHaveProperty('windowTokens')
      const messages = (await chat.listMessages('long-system-account', item.id, { limit: 10 })).items
      expect(messages).toHaveLength(2)
      expect(messages[1]?.status).toBe('sent')
      await send(item.id, item.lanes[0]!.id, '继续上一轮', [], 'long-system-account')
      const continued = lastSeen()
      if (continued.kind !== 'reply') throw new Error('Expected reply')
      expect(continued.history).toHaveLength(3)
      expect(continued.history[0]?.parts).toEqual(text('你好'))
    }
  })

  test('auto compaction folds older turns before replying', async () => {
    await free.conversations.saveSettings('acct2', { enabled: true, afterTurns: 4, keepRecentTurns: 1, detail: 'brief' })
    const { item } = await free.conversations.create('acct2', 'user', { message: { parts: text('one') } }, 'en')
    await chat.drain()
    const lane = item.lanes[0]!.id
    for (const body of ['two', 'three', 'four', 'five']) await send(item.id, lane, body, [], 'acct2')
    // Four finished turns are not over the threshold of four; the fifth is.
    expect(lastSeen().kind === 'reply' && lastSeen()).not.toHaveProperty('compaction')
    await send(item.id, lane, 'six', [], 'acct2')
    const context = lastSeen()
    if (context.kind !== 'reply') throw new Error('expected a reply')
    expect(context.compaction?.foldedTurns).toBe(4)
    expect(context.history.map(message => message.role)).toEqual(['user', 'assistant', 'user'])
    // The scripted model skips the compactor, so the test lands the checkpoint the way the free chain does.
    await context.compaction!.save('Earlier: one to four.', { runId: 'run' })
    await send(item.id, lane, 'seven', [], 'acct2')
    const next = lastSeen()
    expect(next.kind === 'reply' && next.summary).toBe('Earlier: one to four.')
    expect(next.kind === 'reply' && next.history.map(message => message.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user'])
  })
})
