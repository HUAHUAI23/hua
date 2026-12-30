import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { CloudOperation } from '@hua/account'
import { MediaObjectIdSchema } from '@hua/contracts'
import { MediaError, type ImportUrlOptions } from '@hua/media-store'
import { createMockHttpServer, createTestEnvironment } from '@hua/test-support'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { FakeCloudMediaGateway } from '../../generation-cloud/src/index.ts'
import type { GenTasksService } from '../src/index.ts'
import { cloudHost, downloadOrigin, identity, input } from './cloud-host.ts'
import { reopen } from './fixture.ts'

async function twoOutputs() {
  const images = await Promise.all(['red', 'blue'].map(background =>
    sharp({ create: { width: 2, height: 2, channels: 3, background } }).png().toBuffer()))
  return images.map(bytes => ({
    file: bytes, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), mime: 'image/png',
  }))
}

const rejectedLink = () => new MediaError('HUA_MEDIA_REMOTE_FETCH_FAILED', 'LINK_REJECTED')
const slotOf = (url: string) => Number(new URL(url).pathname.at(-1))

describe('cloud output download', () => {
  /** The gateway delivers both slots on submission, so every test starts at the download. */
  async function delivered(trusted?: readonly string[], onSubmitted?: () => void) {
    const env = await createTestEnvironment()
    const outputs = await twoOutputs()
    await Promise.all(outputs.map(({ file }, slot) => writeFile(join(env.home, `${slot}.png`), file)))
    let gatewayNow = 1_000
    const gateway = new FakeCloudMediaGateway(() => gatewayNow)
    const operations: CloudOperation['name'][] = []
    const failures: Error[] = []
    const host = cloudHost(env.database, env.home, async (operation, signal) => {
      operations.push(operation.name)
      const failure = operation.name === 'getMediaTask' ? failures.shift() : undefined
      if (failure) throw failure
      const response = await gateway.respond(identity as never, operation, signal)
      if (operation.name === 'submitMediaTask') {
        gateway.settleSucceeded(gateway.freezes[0]!.taskId, ...outputs)
        onSubmitted?.()
      }
      return response
    }, trusted)
    const importFile = (url: string, options: ImportUrlOptions) => host.store.importFile(join(env.home, `${slotOf(url)}.png`), options)
    const download = vi.spyOn(host.store, 'importUrl').mockImplementation(importFile)
    const services: GenTasksService[] = []
    onTestFinished(async () => {
      for (const service of services) service.dispose()
      await env.cleanup()
    })
    const open = (...args: Parameters<typeof host.open>) => {
      const service = host.open(...args)
      services.push(service)
      return service
    }
    const stored = () => env.database.read(db => db.get('SELECT * FROM gen_tasks'))
    const paidOnce = () => {
      expect(operations.filter(name => name === 'submitMediaTask')).toHaveLength(1)
      expect(gateway.providerSubmissions).toHaveLength(1)
    }
    return { ...host, open, env, gateway, operations, failures, outputs, download, importFile, stored, paidOnce, expire: () => { gatewayNow += 73 * 3_600_000 } }
  }

  it.each(['queued', 'unsent', 'receipt', 'running', 'restart', 'lost receipt', 'cancellation'] as const)(
    'resumes after vendor removal during %s without a second gateway submission', async stage => {
      let tasks: GenTasksService
      const { open, vendor, operations, download, gateway, paidOnce, stored } = await delivered(undefined, () => {
        if (stage === 'receipt' || stage === 'lost receipt') vendor(tasks, false)
        if (stage === 'lost receipt') tasks.dispose()
      })
      let disabled = false
      tasks = open({
        emit(_event, task) {
          if (disabled) return
          if ((stage === 'unsent' && task.status === 'submitting')
            || ((stage === 'running' || stage === 'restart' || stage === 'cancellation') && task.status === 'running')) {
            disabled = true
            vendor(tasks, false)
          }
        },
      })
      const { id } = tasks.create(input)
      if (stage === 'queued') vendor(tasks, false)
      if (stage === 'lost receipt') {
        await vi.waitFor(() => { expect(gateway.freezes).toHaveLength(1) })
      } else {
        await vi.waitFor(() => { expect(tasks.get(id)?.modelDisplay?.unavailable).toBe(true) })
      }
      const before = stored()
      if (stage === 'restart' || stage === 'lost receipt' || stage === 'unsent') {
        tasks.dispose()
        tasks = open()
        await vi.waitFor(() => { expect(tasks.get(id)?.modelDisplay?.unavailable).toBe(true) })
      }
      const queued = stage === 'queued' || stage === 'unsent'
      expect(operations).toEqual(queued ? [] : ['submitMediaTask'])
      expect(download).not.toHaveBeenCalled()
      if (!queued && stage !== 'lost receipt') {
        expect(tasks.get(id)).toMatchObject({ status: 'running', providerTaskId: gateway.freezes[0]!.taskId })
      }
      if (stage === 'cancellation') {
        await expect(tasks.cancel(id)).rejects.toMatchObject({ code: 'HUA_TASK_CANCEL_UNCONFIRMED' })
        expect(tasks.get(id)?.cancelRequestedAt).toBeDefined()
      }
      vendor(tasks, true)
      tasks.vendorChanged({ keys: [input.draft.model], available: true })
      await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
      expect(tasks.get(id)?.providerTaskId).toBe(gateway.freezes[0]!.taskId)
      if (!queued) expect(stored()?.submission_token).toBe(before?.submission_token)
      if (stage === 'lost receipt') expect(operations).toContain('getMediaTaskByKey')
      expect(download.mock.calls.map(([url]) => slotOf(url))).toEqual([0, 1])
      paidOnce()
    },
  )

  it('resumes only the unfinished slot after a vendor reload and restart during download', async () => {
    const { open, vendor, download, importFile, paidOnce, operations } = await delivered()
    download.mockImplementation((url, options) => slotOf(url) === 0 ? importFile(url, options)
      : new Promise((_resolve, reject) => { options.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }) }))
    const tasks = open()
    const { id } = tasks.create(input)
    await vi.waitFor(() => { expect(download).toHaveBeenCalledTimes(2) })
    const providerTaskId = tasks.get(id)?.providerTaskId
    vendor(tasks, false)
    expect(download.mock.calls[1]![1].signal?.aborted).toBe(true)
    tasks.dispose()
    const restarted = open()
    await vi.waitFor(() => {
      expect(restarted.get(id)).toMatchObject({ status: 'downloading', providerTaskId, modelDisplay: { unavailable: true } })
    })
    const before = operations.length
    download.mockClear().mockImplementation(importFile)
    vendor(restarted, true)
    await vi.waitFor(() => { expect(restarted.get(id)?.status).toBe('succeeded') })
    expect(operations.slice(before)).toEqual(['getMediaTask'])
    expect(download.mock.calls.map(([url]) => slotOf(url))).toEqual([1])
    expect(restarted.get(id)?.resources).toHaveLength(2)
    paidOnce()
  })

  it('imports each slot with its promised content and keeps links out of SQLite', async () => {
    const { open, download, outputs, stored, paidOnce } = await delivered()
    const saved: unknown[] = []
    const importOutput = download.getMockImplementation()!
    download.mockImplementation((...args) => { saved.push(stored()?.provider_result_json); return importOutput(...args) })
    const tasks = open()
    const { id } = tasks.create(input)
    await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
    expect(tasks.get(id)?.resources.map(({ slot, ordinal }) => [slot, ordinal])).toEqual([['default', 0], ['output_1', 1]])
    expect(download.mock.calls.map(([, options]) => options)).toEqual(outputs.map(({ sha256, bytes, mime }) => ({
      purpose: 'generation_output', signal: expect.any(AbortSignal) as AbortSignal, maxRedirects: 0, expected: { sha256, bytes, mime },
      onCommit: expect.any(Function) as () => void,
    })))
    expect(saved.join()).not.toContain(downloadOrigin)
    expect(saved[1]).toContain('mediaObjectId')
    paidOnce()
  })

  it('renews a rejected link by the original ID but resumes an interrupted transfer on the same link', async () => {
    const { open, download, operations, paidOnce } = await delivered()
    download.mockRejectedValueOnce(new MediaError('HUA_MEDIA_REMOTE_FETCH_FAILED')).mockRejectedValueOnce(rejectedLink())
    const tasks = open()
    const { id } = tasks.create(input)
    await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
    const urls = download.mock.calls.map(([url]) => url)
    expect(urls.map(slotOf)).toEqual([0, 0, 0, 1])
    expect(urls[1]).toBe(urls[0])
    expect(urls[2]).not.toBe(urls[0])
    expect(new URL(urls[3]!).search).toBe(new URL(urls[2]!).search)
    expect(operations.filter(name => name === 'getMediaTask')).toHaveLength(2)
    paidOnce()
  })

  it('trusts the gateway rather than a fast local clock about object expiry', async () => {
    const { open } = await delivered()
    const tasks = open({ now: () => Date.now() })
    const { id } = tasks.create(input)
    await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
  })

  it('reports an expired object, keeps the charge and never regenerates by itself', async () => {
    const { open, download, expire, stored, paidOnce } = await delivered()
    download.mockImplementationOnce(() => { expire(); return Promise.reject(rejectedLink()) })
    const tasks = open()
    const { id } = tasks.create(input)
    await vi.waitFor(() => { expect(tasks.get(id)).toMatchObject({
      status: 'failed', errorCode: 'HUA_TASK_RESULT_EXPIRED', actualAmount: 100, resources: [],
    }) })
    expect(stored()?.provider_result_json).toBeNull()
    paidOnce()
  })

  it('keeps the paid result when renewal fails and retries only the missing slot', async () => {
    const { open, download, importFile, failures, stored, paidOnce } = await delivered()
    download.mockImplementation((url, options) => slotOf(url) ? Promise.reject(rejectedLink()) : importFile(url, options))
    const tasks = open({ config: { pollBackoffMs: [5], downloadRetryLimit: 1 } })
    const { id } = tasks.create(input)
    await vi.waitFor(() => { expect(tasks.get(id)).toMatchObject({
      status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED', actualAmount: 100, resources: [],
    }) })
    expect(stored()?.provider_result_json).toContain('mediaObjectId')
    download.mockClear().mockImplementation(importFile)
    failures.push(new Error('offline'), new Error('offline'))
    tasks.retry(id, { downloadOnly: true })
    await vi.waitFor(() => { expect(failures).toHaveLength(0); expect(tasks.get(id)?.status).toBe('failed') })
    expect(tasks.get(id)?.errorCode).toBe('HUA_TASK_DOWNLOAD_FAILED')
    expect(download).not.toHaveBeenCalled()
    tasks.retry(id)
    await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
    expect(download.mock.calls.map(([url]) => slotOf(url))).toEqual([1])
    expect(tasks.get(id)?.resources).toHaveLength(2)
    expect(() => tasks.retry(id, { downloadOnly: true })).toThrow()
    paidOnce()
  })

  it('refuses a link outside the trusted storage hosts without sending a request', async () => {
    const { open, download, stored, paidOnce } = await delivered(['https://objects.example.test'])
    const tasks = open()
    const { id } = tasks.create(input)
    await vi.waitFor(() => { expect(tasks.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED' }) })
    expect(download).not.toHaveBeenCalled()
    expect(stored()?.provider_result_json).not.toBeNull()
    paidOnce()
  })

  it('stops the transfer after an account switch and resumes with a fresh link for the original account', async () => {
    const { open, account, download, importFile, operations, paidOnce } = await delivered()
    download.mockImplementation((url, options) => slotOf(url) === 0 ? importFile(url, options)
      : new Promise((_resolve, reject) => { options.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }) }))
    const tasks = open()
    const { id } = tasks.create(input)
    await vi.waitFor(() => { expect(download).toHaveBeenCalledTimes(2) })
    const { signal } = download.mock.calls[1]![1]
    tasks.pauseCloudDownloads()
    expect(signal?.aborted).toBe(false)
    account.bind({ ...identity, accountId: 'other' })
    tasks.pauseCloudDownloads()
    expect(signal?.aborted).toBe(true)
    expect(tasks.get(id)?.cloudDisplay).toMatchObject({ phase: 'downloading', pause: 'account_mismatch' })
    tasks.refreshCloudDisplay(true)
    expect(tasks.get(id)?.cloudDisplay?.pause).toBe('offline')
    tasks.refreshCloudDisplay(false)
    const before = operations.length
    tasks.resumeCloudTasks()
    await new Promise(resolve => setImmediate(resolve))
    expect(tasks.get(id)?.status).toBe('downloading')
    expect(operations).toHaveLength(before)
    download.mockClear().mockImplementation(importFile)
    account.bind(identity)
    tasks.resumeCloudTasks()
    await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
    expect(download.mock.calls.map(([url]) => slotOf(url))).toEqual([1])
    expect(operations.slice(before)).toEqual(['getMediaTask'])
    paidOnce()
  })

  /** Slot 0 is imported and recorded, then slot 1 fails, so an explicit retry has to reuse or replace slot 0. */
  async function halfDelivered() {
    const host = await delivered()
    const { open, download, importFile, store, env } = host
    download.mockImplementation((url, options) => slotOf(url) ? Promise.reject(rejectedLink()) : importFile(url, options))
    const tasks = open({ config: { pollBackoffMs: [5], downloadRetryLimit: 0 } })
    const { id } = tasks.create(input)
    await vi.waitFor(() => { expect(tasks.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED' }) })
    const mediaId = MediaObjectIdSchema.parse(env.database.read(db => db.get('SELECT id FROM media_objects'))?.id)
    download.mockClear().mockImplementation(importFile)
    return { ...host, tasks, id, mediaId, original: store.pathFor(mediaId) }
  }

  it.each(['missing', 'trashed'] as const)('downloads a finished slot again when its original is %s', async state => {
    const { tasks, id, mediaId, original, env, store, download, paidOnce } = await halfDelivered()
    if (state === 'missing') await rm(original)
    else env.database.transaction(db => { db.writeSyncable('media_objects', { id: mediaId, status: 'trashed' }) })
    tasks.retry(id)
    await vi.waitFor(() => { expect(tasks.get(id)?.status).toBe('succeeded') })
    expect(download.mock.calls.map(([url]) => slotOf(url))).toEqual([0, 1])
    expect(tasks.get(id)?.resources[0]?.mediaId).toBe(mediaId)
    expect(store.pathFor(mediaId)).toBe(original)
    paidOnce()
  })

  it.each(['corrupt', 'quarantined'])('does not replace a finished slot whose original is %s', async state => {
    const { tasks, id, mediaId, env, download, stored, paidOnce } = await halfDelivered()
    env.database.transaction(db => db.run('UPDATE media_local_state SET availability=? WHERE media_id=?', [state, mediaId]))
    tasks.retry(id)
    await vi.waitFor(() => { expect(tasks.get(id)).toMatchObject({ status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED' }) })
    expect(download).not.toHaveBeenCalled()
    expect(stored()?.provider_result_json).toContain(mediaId)
    paidOnce()
  })
})

it.concurrent.each([
  ['after slot 0', 'available', [1]],
  ['before slot 1', 'available', [1]],
  ['before slot 1', 'available without the slot 0 original', [0, 1]],
  ['after slot 1', 'available', []],
  ['after slot 1', 'expired', []],
  ['after delivery', 'expired', []],
] as const)('delivers each slot once after the Host crashes %s and the remote objects are %s', async (point, state, remaining) => {
  const env = await createTestEnvironment()
  const http = await createMockHttpServer()
  const outputs = await twoOutputs()
  await Promise.all(outputs.map(({ file }, slot) => writeFile(join(env.home, `${slot}.png`), file)))
  // The gateway outlives the Host, as it does in production.
  let gatewayNow = 1_000
  const gateway = new FakeCloudMediaGateway(() => gatewayNow)
  const answer = async (operation: CloudOperation, signal: AbortSignal) => {
    const response = await gateway.respond(identity as never, operation, signal)
    if (operation.name === 'submitMediaTask') gateway.settleSucceeded(gateway.freezes[0]!.taskId, ...outputs)
    return response
  }
  http.route('POST', '/', async (request, response) => {
    let body = ''
    for await (const chunk of request) body += String(chunk)
    const result = await answer(JSON.parse(body) as CloudOperation, new AbortController().signal)
    response.writeHead(result.status, { 'content-type': 'application/json' }).end(await result.text())
  })
  env.database.close()
  try {
    await promisify(execFile)(process.execPath, [
      '--import', 'tsx/esm', fileURLToPath(new URL('./cloud-crash-host.ts', import.meta.url)), env.databasePath, env.home, http.baseUrl + '/', point,
    ], { timeout: 25_000 })
    const db = reopen(env.databasePath, env.home)
    const { store, open } = cloudHost(db, env.home, answer)
    const crashed = db.read(tx => tx.all('SELECT id FROM media_objects ORDER BY id'))
    if (state === 'expired') gatewayNow += 73 * 3_600_000
    else if (state !== 'available') await rm(store.pathFor(MediaObjectIdSchema.parse(crashed[0]?.id)))
    const signaturesBefore = gateway.signatures
    const download = vi.spyOn(store, 'importUrl').mockImplementation((url, options) =>
      store.importFile(join(env.home, `${slotOf(url)}.png`), options))
    const tasks = open()
    try {
      await vi.waitFor(() => { expect(tasks.list()[0]?.status).toBe('succeeded') })
      expect(download.mock.calls.map(([url]) => slotOf(url))).toEqual(remaining)
      for (const [url] of download.mock.calls) {
        expect(Number(new URL(url).searchParams.get('signature'))).toBeGreaterThan(signaturesBefore)
      }
      const [task] = tasks.list()
      expect(task).toMatchObject({ attempt: 1, actualAmount: 100 })
      const media = db.read(tx => tx.all('SELECT id,sha256 FROM media_objects ORDER BY id'))
      expect(media).toHaveLength(2)
      for (const { id } of crashed) expect(media.map(object => object.id)).toContain(id)
      expect(task?.resources.map(({ mediaId }) => media.find(object => object.id === mediaId)?.sha256))
        .toEqual(outputs.map(({ sha256 }) => sha256))
      expect(db.read(tx => tx.all("SELECT media_id FROM media_runtime_refs WHERE owner_kind='task'"))).toHaveLength(2)
      expect(db.read(tx => tx.get('SELECT provider_result_json AS result FROM gen_tasks'))?.result).toBeNull()
      expect(gateway.providerSubmissions).toHaveLength(1)
      expect(gateway.freezes).toHaveLength(1)
    } finally {
      tasks.dispose()
      db.close()
    }
  } finally {
    await http.cleanup()
    await env.cleanup()
  }
}, 40_000)
