/** Run the Host client on the private Node connection before publishing readiness. */

import assert from 'node:assert/strict'
import { DesktopSafeStorageClient, SafeStorageError } from '../../src/safe-storage-client.ts'

async function expectControl(type: string): Promise<void> {
  const message = await new Promise<unknown>((resolve) => { process.once('message', resolve) })
  assert.ok(typeof message === 'object' && message !== null && 'type' in message)
  assert.equal(message.type, type)
}

assert.equal(process.env.ELECTRON_RUN_AS_NODE, '1')
if (!process.send) throw new Error('Host fixture requires private IPC')
const client = new DesktopSafeStorageClient()
process.send({ type: 'starting', runId: 'c254ab28-97c9-4382-95e6-2db9c66f98c8' })
await expectControl('desktop-auth')

try {
  if (process.env.TEST_KEYRING === 'basic_text') {
    const calls = [client.probe(), client.encryptString('sample'), client.decryptString(Buffer.from([1]))]
    await Promise.all(calls.map(call => assert.rejects(call, (error: unknown) =>
      error instanceof SafeStorageError && error.code === 'SAFE_STORAGE_UNAVAILABLE')))
  } else {
    await client.probe()
    await Promise.all(Array.from({ length: 16 }, async (_, index) => {
      const value = `凭据🔑\0${index}`
      const encrypted = await client.encryptString(value)
      assert.ok(!encrypted.equals(Buffer.from(value)))
      assert.equal(await client.decryptString(encrypted), value)
    }))
  }
} finally {
  client.dispose()
}

process.send({ type: 'ready', url: 'http://127.0.0.1:3080/' })
await expectControl('shutdown')
process.send({ type: 'shutdown-complete' }, () => { process.disconnect() })
