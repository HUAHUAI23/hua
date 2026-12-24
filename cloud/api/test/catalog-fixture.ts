import type { CatalogStorage } from '../src/catalog/storage.ts'
import sample from '../../openapi/samples/catalog-release.json'

export { sample }

/** RFC 8032 §7.1 test 1. A published test vector, never a deployment key. */
const seed = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'

/** Signs the shared sample. The desktop client verifies the same file with the public key stored in it. */
export async function sampleKey() {
  const der = Buffer.from('302e020100300506032b657004220420' + seed, 'hex')
  return { kid: sample.manifest.kid, privateKey: await crypto.subtle.importKey('pkcs8', der, 'Ed25519', false, ['sign']) }
}

/** In-memory buckets. `beforePublish` can delay or fail an upload. */
export class MemoryStorage implements CatalogStorage {
  readonly staged = new Map<string, Uint8Array>()
  readonly released = new Map<string, Uint8Array>()
  uploads = 0
  beforePublish: (key: string) => Promise<void> = async () => {}

  async readStaged(kind: string, name: string, limit: number) {
    return this.staged.get(`${kind}/${name}`)?.slice(0, limit)
  }

  async publish(key: string, bytes: Uint8Array) {
    this.uploads++
    await this.beforePublish(key)
    this.released.set(key, bytes)
  }
}
