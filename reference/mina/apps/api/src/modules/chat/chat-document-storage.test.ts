import { describe, expect, test } from 'bun:test'
import { ChatFilePartSchema, type ChatEvent } from '@mina/contracts/modules/chat'
import { ChatService } from './chat.service'
import { ChatAttachmentReader } from './chat-attachment-reader'
import { InMemoryChatEventBus } from './chat-event-bus'
import { MediaObjectService } from '../media/media-object.service'
import { FakeChatRepository, FakeMediaObjectRepository, FakeObjectStorage } from '../../test/doubles'
import { FakeAttachmentTextRepository } from '../../test/doubles/media/fake-attachment-text.repository'

const setup = async () => {
  const mediaRepository = new FakeMediaObjectRepository()
  const media = new MediaObjectService(mediaRepository, new FakeObjectStorage(), { fetch: async () => { throw new Error('No external fetch') } })
  const texts = new FakeAttachmentTextRepository(mediaRepository)
  const events = new InMemoryChatEventBus(), messages = new FakeChatRepository()
  const service = new ChatService(messages, media, events, undefined, { attachmentTexts: texts })
  const thread = await service.createThread('owner', {})
  const source = await media.createFromBuffer({ accountId: 'owner', body: new TextEncoder().encode('全文😀'.repeat(20000)),
    kind: 'file', mimeType: 'text/plain', origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped' })
  let sourceReads = 0
  const read = media.readBody.bind(media)
  media.readBody = async (...args) => { sourceReads++; return read(...args) }
  return { media, mediaRepository, texts, events, messages, service, thread, source, sourceReads: () => sourceReads }
}

describe('chat immutable document storage', () => {
  test('prepare returns one preview; send, list and broadcasts contain only a trusted reference and reuse extraction', async () => {
    const h = await setup()
    const input = { mediaObjectId: h.source.id, name: '全文.txt' }
    const preview = ChatFilePartSchema.parse(await h.service.prepareAttachment('owner', input))
    expect(preview.extracted?.text.length).toBe(80000)
    expect(preview.extractedRef?.characters).toBe(80000)
    const published: ChatEvent[] = []
    h.events.subscribe(h.thread.id, event => published.push(event))
    const message = await h.service.createMessage('owner', 'user', h.thread.id, { assistantResponse: false, parts: [{ type: 'file', ...input }] })
    expect(message.parts[0]).toMatchObject({ extractedRef: preview.extractedRef })
    expect(message.parts[0]).not.toHaveProperty('extracted')
    expect(JSON.stringify(published)).not.toContain(preview.extracted!.text)
    const history = await h.service.listMessages('owner', h.thread.id, { limit: 50 })
    expect(JSON.stringify(history)).not.toContain(preview.extracted!.text)
    expect(await h.service.getAttachmentText('owner', h.thread.id, message.id, 0)).toEqual(preview.extracted!)
    expect(h.sourceReads()).toBe(1)
    expect(h.texts.rows.size).toBe(1)
    await expect(h.service.createMessage('owner', 'user', h.thread.id, { assistantResponse: false, parts: Array.from({ length: 3 }, () => ({ type: 'file' as const, ...input })) })).rejects.toMatchObject({ code: 'ATTACHMENT_TOTAL_TEXT_LIMIT' })
    expect(h.sourceReads()).toBe(1)
    expect((await h.service.listMessages('owner', h.thread.id, { limit: 50 })).items.length).toBe(1)
  })

  test('source deletion does not invalidate historical text or retry model input, but prevents a new attachment', async () => {
    const h = await setup()
    const message = await h.service.createMessage('owner', 'user', h.thread.id, { assistantResponse: false, parts: [{ type: 'file', mediaObjectId: h.source.id, name: 'archive.txt' }] })
    h.mediaRepository.writeForTest({ ...h.source, deletedAt: new Date().toISOString(), purgedAt: new Date().toISOString() })
    const extracted = await h.service.getAttachmentText('owner', h.thread.id, message.id, 0)
    const reader = new ChatAttachmentReader(h.media, { attachmentTexts: h.texts })
    expect(await reader.toUserContent('owner', message.parts)).toBe(`[Attached file: archive.txt]\n${extracted.text}`)
    expect(h.sourceReads()).toBe(1)
    await expect(h.service.prepareAttachment('owner', { mediaObjectId: h.source.id, name: 'archive.txt' })).rejects.toMatchObject({ status: 404 })
    await expect(reader.toUserContent('foreign', message.parts)).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_NOT_FOUND' })
  })

  test('without a source checksum, hashes the bytes again but reuses the existing extraction', async () => {
    const h = await setup()
    h.mediaRepository.writeForTest({ ...h.source, checksum: undefined })
    let saves = 0
    const save = h.texts.save.bind(h.texts)
    h.texts.save = async input => { saves++; return save(input) }
    const input = { mediaObjectId: h.source.id, name: 'notes.txt' }
    const preview = ChatFilePartSchema.parse(await h.service.prepareAttachment('owner', input))
    const message = await h.service.createMessage('owner', 'user', h.thread.id, { assistantResponse: false, parts: [{ type: 'file', ...input }] })
    expect(message.parts[0]).toMatchObject({ extractedRef: preview.extractedRef })
    expect(message.parts[0]).not.toHaveProperty('extracted')
    expect(h.sourceReads()).toBe(2)
    expect(saves).toBe(1)
  })

  test('missing or corrupt referenced body never falls back to source bytes or supplied inline text', async () => {
    const h = await setup()
    const preview = ChatFilePartSchema.parse(await h.service.prepareAttachment('owner', { mediaObjectId: h.source.id, name: 'archive.txt' }))
    const reader = new ChatAttachmentReader(h.media, { attachmentTexts: h.texts })
    h.texts.rows.get(preview.extractedRef!.id)!.document.text = 'corrupt'
    await expect(reader.toUserContent('owner', [preview])).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_CORRUPT' })
    h.texts.rows.clear()
    await expect(reader.toUserContent('owner', [preview])).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_NOT_FOUND' })
    await expect(new ChatAttachmentReader(h.media).toUserContent('owner', [preview])).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_NOT_FOUND' })
    expect(h.sourceReads()).toBe(1)
  })

  test('extraction failure or an unexpected source checksum never creates a partial message', async () => {
    const h = await setup()
    h.media.readBody = async () => new TextEncoder().encode('different source bytes')
    await expect(h.service.createMessage('owner', 'user', h.thread.id, { assistantResponse: false, parts: [{ type: 'file', mediaObjectId: h.source.id, name: 'notes.txt' }] })).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_CORRUPT' })
    expect(h.texts.rows.size).toBe(0)
    expect((await h.service.listMessages('owner', h.thread.id, { limit: 50 })).items).toEqual([])
  })
})
