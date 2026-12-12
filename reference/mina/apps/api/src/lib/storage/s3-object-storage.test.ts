import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { S3Client } from '@aws-sdk/client-s3'

import { MULTIPART_PART_BYTES, MULTIPART_THRESHOLD_BYTES, S3_CONNECTION_TIMEOUT_MS, S3ObjectStorage, s3ClientConfigs } from './s3-object-storage'

const config = {
  accessKeyId: 'test-access-key',
  bucket: 'mina-test',
  endpoint: 'https://objectstorage.example.com',
  forcePathStyle: true,
  region: 'us-east-1',
  rootPrefix: 'users',
  secretAccessKey: 'test-secret-key',
}

describe('S3ObjectStorage endpoints', () => {
  test('server calls dial the internal endpoint while presigning keeps the public one', () => {
    const configs = s3ClientConfigs({ ...config, internalEndpoint: 'http://object-storage.internal:9000' })
    expect(configs.data.endpoint).toBe('http://object-storage.internal:9000')
    expect(configs.presign?.endpoint).toBe('https://objectstorage.example.com')
  })

  test('presigned browser URLs point at the public endpoint', async () => {
    const storage = new S3ObjectStorage({ ...config, internalEndpoint: 'http://object-storage.internal:9000' })
    const get = new URL(await storage.createPresignedGetUrl({ accountId: 'acct_1', expiresInSeconds: 60, key: 'users/acct_1/media/a.png' }))
    const put = new URL((await storage.createPresignedPutUrl({ accountId: 'acct_1', expiresInSeconds: 60, objectName: 'b.png', scope: 'media' })).url)
    expect([get.host, put.host]).toEqual(['objectstorage.example.com', 'objectstorage.example.com'])
  })

  test('without an internal endpoint one client serves both paths', () => {
    const configs = s3ClientConfigs(config)
    expect(configs.data.endpoint).toBe('https://objectstorage.example.com')
    expect(configs.presign).toBeUndefined()
  })
})

describe('S3ObjectStorage file uploads', () => {
  /** Records each command by name; the handler decides what it returns or throws. */
  const fakeClient = (handle: (name: string, input: Record<string, unknown>, calls: number) => unknown) => {
    const calls: { name: string; input: Record<string, unknown>; bytes?: number }[] = []
    const client = { send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const body = command.input.Body as Uint8Array | undefined
      calls.push({ name: command.constructor.name, input: command.input, ...(body ? { bytes: body.byteLength } : {}) })
      return handle(command.constructor.name, command.input, calls.filter(call => call.name === command.constructor.name).length)
    } } as unknown as S3Client
    return { client, calls }
  }
  const withFile = async (bytes: number, run: (path: string) => Promise<void>) => {
    const dir = await mkdtemp(join(tmpdir(), 'mina-s3-file-'))
    try {
      const path = join(dir, 'out.mp4')
      await writeFile(path, new Uint8Array(bytes))
      await run(path)
    } finally { await rm(dir, { recursive: true, force: true }) }
  }

  test('server requests fail on a connection that never opens or a response that never starts', () => {
    expect(s3ClientConfigs(config).data.requestHandler).toEqual({ connectionTimeout: S3_CONNECTION_TIMEOUT_MS, socketTimeout: 120_000 })
  })

  test('a small file goes up in one request; a large one in parts read from disk, a failed part retried once', async () => {
    await withFile(1024, async path => {
      const { client, calls } = fakeClient(() => ({}))
      const stored = await new S3ObjectStorage(config, client).putFile({ accountId: 'acct_1', path, byteSize: 1024, objectName: 'a.mp4', scope: 'media', contentType: 'video/mp4' })
      expect(calls.map(call => call.name)).toEqual(['PutObjectCommand'])
      expect(stored.key).toBe('users/acct_1/media/a.mp4')
    })
    const size = 2 * MULTIPART_PART_BYTES + 5
    await withFile(size, async path => {
      const { client, calls } = fakeClient((name, _input, count) => {
        if (name === 'CreateMultipartUploadCommand') return { UploadId: 'up_1' }
        if (name === 'UploadPartCommand' && count === 2) throw new Error('connection reset')
        if (name === 'UploadPartCommand') return { ETag: `"etag-${count}"` }
        return {}
      })
      await new S3ObjectStorage(config, client).putFile({ accountId: 'acct_1', path, byteSize: size, objectName: 'b.mp4', scope: 'media' })
      expect(calls.map(call => call.name)).toEqual(['CreateMultipartUploadCommand', 'UploadPartCommand', 'UploadPartCommand', 'UploadPartCommand',
        'UploadPartCommand', 'CompleteMultipartUploadCommand'])
      const parts = calls.filter(call => call.name === 'UploadPartCommand')
      expect(parts.map(call => [call.input.PartNumber, call.bytes])).toEqual([[1, MULTIPART_PART_BYTES], [2, MULTIPART_PART_BYTES], [2, MULTIPART_PART_BYTES], [3, size - 2 * MULTIPART_PART_BYTES]])
      expect((calls.at(-1)!.input.MultipartUpload as { Parts: unknown[] }).Parts).toHaveLength(3)
    })
  })

  test('a part that keeps failing ends the upload and asks the bucket to drop the parts', async () => {
    const size = MULTIPART_THRESHOLD_BYTES + 1
    await withFile(size, async path => {
      const { client, calls } = fakeClient(name => {
        if (name === 'CreateMultipartUploadCommand') return { UploadId: 'up_2' }
        if (name === 'UploadPartCommand') throw new Error('stalled')
        return {}
      })
      await expect(new S3ObjectStorage(config, client).putFile({ accountId: 'acct_1', path, byteSize: size, objectName: 'c.mp4', scope: 'media' }))
        .rejects.toThrow('stalled')
      expect(calls.map(call => call.name)).toEqual(['CreateMultipartUploadCommand', 'UploadPartCommand', 'UploadPartCommand', 'AbortMultipartUploadCommand'])
    })
  })
})
