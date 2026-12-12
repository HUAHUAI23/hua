import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { eq } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { chatAssistantRuns } from '../../db/schema'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleChatRepository } from './chat.drizzle-repository'
import { ChatService } from './chat.service'
import { InMemoryChatEventBus } from './chat-event-bus'
import { MediaObjectService } from '../media/media-object.service'
import { FakeMediaObjectRepository, FakeObjectStorage } from '../../test/doubles'

for (const source of ['system', 'user'] as const) for (const boundary of ['unknown', 'saved'] as const) {
  test(`SIGKILL ${source} chat at ${boundary} boundary never issues an automatic replacement request`, async () => {
    if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
    const scope = `chat_crash_${crypto.randomUUID().replaceAll('-', '')}`
    const admin = postgres(process.env.MINA_POSTGRES_TEST_DATABASE_URL!, { max: 1, onnotice() {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL!); url.searchParams.set('search_path', scope)
    const client = postgres(url.toString(), { max: 2, onnotice() {} })
    const db = drizzle({ client }) as MinaDbClient
    const repository = new DrizzleChatRepository(db)
    const requestStarted = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    let providerCalls = 0
    const provider = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch() {
      providerCalls++; requestStarted.resolve()
      if (boundary === 'unknown') await release.promise
      return new Response('Complete synthetic reply, 已生成。')
    } })
    let child: ReturnType<typeof spawn> | undefined, exited: Promise<unknown> | undefined
    let watchdog: ReturnType<typeof setTimeout> | undefined
    try {
      await createSchemaTables(client, ['chat_threads', 'chat_messages', 'chat_message_parts', 'chat_message_attachments', 'chat_assistant_runs', 'chat_run_steps'])
      const timestamp = new Date().toISOString()
      await repository.createThread({ id: 'thread', accountId: 'owner', timestamp })
      await repository.createMessageWithAssistantRun({ accountId: 'owner', userId: 'user', threadId: 'thread',
        assistantRunId: 'run', assistantMessageId: 'assistant', userMessageId: 'message', timestamp, maxAttempts: 3,
        credentialSource: source, ...(source === 'user' ? { credentialVersionId: 'synthetic-version' } : {}),
        parts: [{ type: 'text', text: 'Synthetic request' }] })
      child = spawn(process.execPath, ['--no-env-file', 'apps/api/src/test/fixtures/chat-crash-worker.ts'], {
        cwd: resolve(import.meta.dir, '../../../../..'), stdio: ['ignore', 'pipe', 'pipe'], env: {
          ...process.env, MINA_TEST_CHAT_PROVIDER: provider.url.toString(), MINA_TEST_CHAT_DATABASE: url.toString(), MINA_TEST_CHAT_BOUNDARY: boundary,
        },
      })
      let output = ''
      child.stdout!.on('data', data => { output = (output + data.toString()).slice(-10_000) })
      child.stderr!.on('data', data => { output = (output + data.toString()).slice(-10_000) })
      exited = new Promise((done, reject) => { child!.once('close', (code, signal) => done({ code, signal })); child!.once('error', reject) })
      watchdog = setTimeout(() => child!.kill('SIGKILL'), 12_000)
      for (let i = 0; i < 500; i++) {
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Worker exited early: ${output}`)
        if (boundary === 'unknown' ? providerCalls === 1 : output.includes('CHAT_RESULT_SAVED')) break
        await new Promise(done => setTimeout(done, 10))
      }
      expect(providerCalls).toBe(1)
      if (boundary === 'saved') expect(output).toContain('CHAT_RESULT_SAVED')
      await requestStarted.promise
      child.kill('SIGKILL')
      expect(await exited).toEqual({ code: null, signal: 'SIGKILL' })
      release.resolve()
      // Force the persisted lease/deadline past due instead of waiting minutes.
      await db.update(chatAssistantRuns).set({ startedAt: new Date(0), updatedAt: new Date(0), deadlineAt: new Date(1) }).where(eq(chatAssistantRuns.id, 'run'))
      let replacementCalls = 0
      const restarted = new ChatService(new DrizzleChatRepository(db),
        new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('Unused') } }),
        new InMemoryChatEventBus(), { isEnabled: () => true, streamAssistantMessage: async () => { replacementCalls++; throw new Error('No model call permitted on recovery') } })
      await restarted.reconcileAssistantRuns()
      await restarted.drain()
      const message = await restarted.getMessage('owner', 'thread', 'assistant')
      if (boundary === 'saved') {
        expect(message.status).toBe('sent')
        expect(message.parts).toEqual([{ type: 'text', text: 'Complete synthetic reply, 已生成。' }])
      } else {
        expect(message).toMatchObject({ status: 'failed', parts: [{ type: 'error', code: 'CHAT_RUN_INTERRUPTED', retryState: 'exhausted', retryable: true }] })
      }
      await restarted.reconcileAssistantRuns()
      await restarted.drain()
      expect(replacementCalls).toBe(0)
      expect(providerCalls).toBe(1)
      expect(await repository.findAssistantRun({ accountId: 'another-tenant', runId: 'run' })).toBeUndefined()
      restarted.stop()
    } finally {
      release.resolve(); clearTimeout(watchdog)
      if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited
      await provider.stop(true); await client.end({ timeout: 1 })
      await admin.unsafe(`DROP SCHEMA "${scope}" CASCADE`); await admin.end({ timeout: 1 })
    }
  }, 20_000)
}
