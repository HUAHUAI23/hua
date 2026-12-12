import { expect, test } from 'bun:test'
import { pdf, docx } from '../../test/builders/document-attachments'
import { MediaObjectSchema } from '@mina/contracts/modules/media/media-object'
import { ScriptAttachmentService } from './script-attachments'
import { extractDocumentText } from '../../lib/documents/extract-document-text'
import { FakeMediaObjectRepository, FakeObjectStorage } from '../../test/doubles'
import { FakeAttachmentTextRepository } from '../../test/doubles/media/fake-attachment-text.repository'
import { MediaObjectService } from '../media/media-object.service'
import { inlineScriptAttachments, storedScriptAttachments, scriptAttachmentIdentities } from './script-attachment-storage'
import { checkHash } from './validation/core'

const bytes = (text: string) => new TextEncoder().encode(text)

const storedFixture = async () => {
  const repository = new FakeMediaObjectRepository(), texts = new FakeAttachmentTextRepository(repository)
  const media = new MediaObjectService(repository, new FakeObjectStorage(), { fetch: async () => { throw new Error('No network') } })
  const source = await media.createFromBuffer({ accountId: 'owner', body: bytes('不可变正文😀'), kind: 'file', mimeType: 'text/plain', origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped' })
  let reads = 0
  const read = media.readBody.bind(media)
  media.readBody = async (...args) => { reads++; return read(...args) }
  return { service: new ScriptAttachmentService(media, texts), texts, media, source, repository, reads: () => reads }
}

test('stores only text references while retaining exactly the legacy model input and request hash', async () => {
  const h = await storedFixture()
  const prepared = await h.service.prepare('owner', [{ mediaObjectId: h.source.id, name: 'notes.txt' }], true)
  expect(prepared.items[0]?.text).toBe('不可变正文😀')
  const stored = storedScriptAttachments(prepared.items)
  expect(stored[0]).not.toHaveProperty('text')
  const retried = await h.service.prepare('owner', stored)
  expect(retried.items).toEqual(prepared.items)
  expect(h.reads()).toBe(1)
  const legacy = prepared.items.map(({ textRef, ...item }) => item)
  expect(inlineScriptAttachments(retried.items)).toEqual(legacy)
  expect(checkHash({ attachments: inlineScriptAttachments(retried.items) })).toBe(checkHash({ attachments: legacy }))
  expect(checkHash(scriptAttachmentIdentities(stored))).toBe(checkHash(scriptAttachmentIdentities(legacy)))
  expect(() => inlineScriptAttachments(stored)).toThrow('SCRIPT_ATTACHMENT_BODY_REQUIRED')
  expect(storedScriptAttachments(stored)).toEqual(stored)
})

test('frozen text requires matching tenant, media, source hash and text integrity; no fallback after a reference fails', async () => {
  const h = await storedFixture()
  const prepared = await h.service.prepare('owner', [{ mediaObjectId: h.source.id, name: 'notes.txt' }])
  const stored = storedScriptAttachments(prepared.items)
  await expect(h.service.prepare('foreign', stored)).rejects.toMatchObject({ status: 404 })
  await expect(h.service.prepare('owner', [{ ...stored[0]!, contentHash: 'f'.repeat(64) }])).rejects.toMatchObject({ code: 'SCRIPT_ATTACHMENT_CHANGED' })
  await expect(h.texts.read('owner', h.source.id, stored[0]!.textRef!, 'f'.repeat(64))).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_NOT_FOUND' })
  h.texts.rows.get(stored[0]!.textRef!.id)!.document.text = 'corrupt'
  await expect(h.service.prepare('owner', stored)).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_CORRUPT' })
  h.texts.rows.clear()
  await expect(h.service.prepare('owner', stored)).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_NOT_FOUND' })
  expect(h.reads()).toBe(1)
})

test('a historical preview survives removal of source bytes while new generation still requires a ready source', async () => {
  const h = await storedFixture()
  const prepared = await h.service.prepare('owner', [{ mediaObjectId: h.source.id, name: 'notes.txt' }])
  const stored = storedScriptAttachments(prepared.items)
  h.repository.writeForTest({ ...h.source, deletedAt: new Date().toISOString(), purgedAt: new Date().toISOString() })
  expect(await h.service.readStored('owner', stored[0]!)).toEqual({ text: '不可变正文😀' })
  await expect(h.service.prepare('owner', stored)).rejects.toMatchObject({ status: 404 })
})

test('a source without checksum is hashed before reuse and the total text limit applies to hydrated references', async () => {
  const h = await storedFixture()
  h.repository.writeForTest({ ...h.source, checksum: undefined })
  const prepared = await h.service.prepare('owner', [{ mediaObjectId: h.source.id, name: 'notes.txt' }])
  expect((await h.service.prepare('owner', storedScriptAttachments(prepared.items))).items).toEqual(prepared.items)
  expect(h.reads()).toBe(2)
  const sources = await Promise.all([1, 2].map(() => h.media.createFromBuffer({ accountId: 'owner', body: bytes('文'.repeat(110000)), kind: 'file', mimeType: 'text/plain', origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped' })))
  const refs = (await Promise.all(sources.map(source => h.service.prepare('owner', [{ mediaObjectId: source.id, name: 'large.txt' }])))).flatMap(result => storedScriptAttachments(result.items))
  await expect(h.service.prepare('owner', refs)).rejects.toMatchObject({ code: 'ATTACHMENT_TOTAL_TEXT_LIMIT' })
})

test('extracts actual PDF and DOCX paragraphs, UTF-8 and UTF-16 text', async () => {
  expect(await extractDocumentText(pdf('A manuscript reference'), 'reference.pdf', 'application/pdf')).toMatchObject({ text: 'A manuscript reference', pages: 1 })
  expect((await extractDocumentText(await docx(), 'reference.docx', 'application/octet-stream')).text).toBe('First paragraph\nSecond paragraph')
  expect((await extractDocumentText(bytes('A\nB'), 'notes.txt', 'text/plain')).text).toBe('A\nB')
  expect((await extractDocumentText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('A\nB', 'utf16le')]), 'notes.txt', 'text/plain')).text).toBe('A\nB')
})

test('rejects unreadable, empty, oversized and image-only PDF content without truncation', async () => {
  await expect(extractDocumentText(pdf(''), 'scan.pdf', 'application/pdf')).rejects.toMatchObject({ code: 'ATTACHMENT_OCR_REQUIRED' })
  await expect(extractDocumentText(bytes('invalid'), 'bad.doc', 'application/msword')).rejects.toMatchObject({ code: 'ATTACHMENT_PARSE_FAILED' })
  await expect(extractDocumentText(bytes(''), 'empty.txt', 'text/plain')).rejects.toMatchObject({ code: 'ATTACHMENT_EMPTY' })
  await expect(extractDocumentText(bytes('x'.repeat(120_001)), 'large.txt', 'text/plain')).rejects.toMatchObject({ code: 'ATTACHMENT_TEXT_LIMIT' })
  await expect(extractDocumentText(new Uint8Array(8 * 1024 * 1024 + 1), 'large.pdf', 'application/pdf')).rejects.toMatchObject({ code: 'ATTACHMENT_TOO_LARGE' })
  await expect(extractDocumentText(bytes('binary'), 'file.exe', 'application/octet-stream')).rejects.toMatchObject({ code: 'ATTACHMENT_UNSUPPORTED' })
})

test('preparation enforces ownership and content identity, and returns actual image bytes', async () => {
  const text = bytes('Original reference'), png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ1EAAAAASUVORK5CYII=', 'base64')
  const calls: string[] = []
  const service = new ScriptAttachmentService({
    async getReadyMediaObject(accountId, mediaObjectId) {
      if (accountId !== 'owner') throw new Error('NOT_OWNED')
      return MediaObjectSchema.parse({ id: mediaObjectId, accountId, kind: mediaObjectId === 'image' ? 'image' : 'file', status: 'ready', bucket: 'test', storageKey: 'test', url: 'test',
        mimeType: mediaObjectId === 'image' ? 'image/png' : 'text/plain', byteSize: mediaObjectId === 'image' ? png.length : text.length, origin: 'user_upload', purpose: 'chat_attachment', retention: 'project_scoped', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    },
    async readBody(_account, id) { calls.push(id); return id === 'image' ? png : text },
    async createReadUrl() { return 'https://example.test/preview' },
  })
  await expect(service.prepare('other', [{ mediaObjectId: 'text', name: 'notes.txt' }])).rejects.toThrow('NOT_OWNED')
  expect(calls).toHaveLength(0)
  const prepared = await service.prepare('owner', [{ mediaObjectId: 'text', name: 'notes.txt' }, { mediaObjectId: 'image', name: 'photo.png' }], true)
  expect(prepared.items[0]).toMatchObject({ kind: 'text', text: 'Original reference' })
  expect(prepared.items[1]).toMatchObject({ kind: 'image', previewUrl: 'https://example.test/preview' })
  expect(prepared.images[0]?.data).toEqual(png)
  await expect(service.prepare('owner', [{ mediaObjectId: 'text', name: 'notes.txt', contentHash: '0'.repeat(64) }])).rejects.toMatchObject({ code: 'SCRIPT_ATTACHMENT_CHANGED' })
  await expect(service.prepare('owner', Array.from({ length: 2 }, () => ({ mediaObjectId: 'text', name: 'notes.txt' })))).rejects.toMatchObject({ code: 'SCRIPT_ATTACHMENT_COUNT' })
})
