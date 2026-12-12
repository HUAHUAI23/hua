import { createHash } from 'node:crypto'
import type { ObjectStorage } from '../../../lib/storage/object-storage'
import { textHash } from '../domain/content-fingerprint'
import type { KnowledgeDocumentStore } from './knowledge-document.port'
import { readInitialKnowledgeSource } from '../seeds/initial-knowledge'

/** Uses a dedicated S3 adapter rooted at platform, never an administrator account. */
export class PlatformKnowledgeDocumentStore implements KnowledgeDocumentStore {
  constructor(private readonly storage: ObjectStorage) {}
  async storeText(text: string) {
    const hash = textHash(text)
    const stored = await this.storage.putObject({ accountId: 'knowledge', scope: 'uploads', objectName: `${crypto.randomUUID()}.txt`, body: text, contentType: 'text/plain; charset=utf-8', metadata: { sha256: hash, purpose: 'platform-knowledge-source' } })
    const saved = await this.read(stored.key)
    if (textHash(new TextDecoder('utf-8', { fatal: true }).decode(saved.body)) !== hash) throw new Error('Knowledge source read-back verification failed.')
    return { objectKey: stored.key, originalHash: hash }
  }
  async read(objectKey: string) {
    const builtin = readInitialKnowledgeSource(objectKey)
    if (builtin) return builtin
    const result = await this.storage.getObject({ accountId: 'knowledge', key: objectKey, maxBytes: 8 * 1024 * 1024 })
    return { body: result.body, contentType: result.contentType ?? 'application/octet-stream' }
  }
  async storeRaw(body: Uint8Array, extension: string, contentType: string) {
    if (!['pdf', 'doc', 'docx', 'txt', 'md'].includes(extension) || !body.byteLength || body.byteLength > 8 * 1024 * 1024) throw new Error('Invalid knowledge source upload.')
    const originalHash = createHash('sha256').update(body).digest('hex')
    // Content addressing makes repeated uploads use the same immutable bytes.
    // Unclaimed objects are retained for the staging sweep, never eagerly deleted.
    const stored = await this.storage.putObject({ accountId: 'knowledge', scope: 'uploads', objectName: `${originalHash}.${extension}`, body, contentType, metadata: { sha256: originalHash, purpose: 'platform-knowledge-source' } })
    if (createHash('sha256').update((await this.read(stored.key)).body).digest('hex') !== originalHash) throw new Error('Knowledge source read-back verification failed.')
    return { objectKey: stored.key, originalHash }
  }
  async discard(objectKey: string) {
    if (readInitialKnowledgeSource(objectKey)) return
    await this.storage.deleteObject({ accountId: 'knowledge', key: objectKey })
  }
}
