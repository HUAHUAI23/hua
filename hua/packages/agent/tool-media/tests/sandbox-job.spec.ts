import { appendFile, mkdir, mkdtemp, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import { formatMediaTransferProgress, openProgressReadStream, runMediaTransferJob } from '../src/job.ts'
import { ensureExportDirectory, resolveSessionSandbox, verifyImportFile } from '../src/sandbox.ts'

async function makeFixture(mode: 'read-only' | 'workspace-write' = 'workspace-write') {
  const root = await mkdtemp(join(tmpdir(), 'hua-media-sbx-'))
  const workspace = join(root, 'workspace')
  const outside = join(root, 'outside')
  const huaHome = join(workspace, '.hua-internal')
  await mkdir(workspace, { recursive: true })
  await mkdir(outside, { recursive: true })
  await mkdir(join(huaHome, 'media'), { recursive: true })
  vi.stubEnv('HUA_HOME', huaHome)

  const ctx = new Context()
  onTestFinished(async () => {
    try {
      await ctx.fiber.dispose()
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  })

  await mountAgentLoopTestDependencies(ctx)
  provideWorkingDirectoryFixture(ctx, workspace)
  if (!ctx.get('sessionProjections')) {
    await ctx.plugin(SessionProjections)
  }
  await ctx.plugin(SandboxPolicy, { mode, workspaceRoot: workspace })
  await ctx.plugin(LocalJobRegistry)
  await mountAgentLoopTestHarness(ctx)
  const { agent } = await ctx.agents.create({
    sessionId: SessionId('sandbox-session'),
    agentOptions: { provider: 'mock', model: 'vision' },
  })
  return { ctx, agent, root, workspace, outside, huaHome }
}

it('enforces allowed directories, blocks external/dangling symlinks and unsupported formats', async () => {
  const { ctx, agent, workspace, outside, huaHome } = await makeFixture('workspace-write')
  const signal = new AbortController().signal
  const sandbox = await resolveSessionSandbox(ctx, agent, 'read', signal)

  const pngBytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'green' } }).png().toBuffer()
  const validPng = join(workspace, 'clips', 'frame.png')
  await mkdir(join(workspace, 'clips'), { recursive: true })
  await writeFile(validPng, pngBytes)

  const verified = await verifyImportFile('clips/frame.png', sandbox, 1024 * 1024, signal)
  expect(verified).toMatchObject({
    fileName: 'frame.png',
    bytes: pngBytes.byteLength,
    family: 'image',
  })

  // Out-of-bounds relative and absolute paths
  const outsidePng = join(outside, 'secret.png')
  await writeFile(outsidePng, pngBytes)
  await expect(verifyImportFile('../outside/secret.png', sandbox, 1024 * 1024, signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_SANDBOX_DENIED' })
  await expect(verifyImportFile(outsidePng, sandbox, 1024 * 1024, signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_SANDBOX_DENIED' })
  await expect(ensureExportDirectory('../outside/exports', sandbox, signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_SANDBOX_DENIED' })

  // Symlink inside workspace pointing outside
  const externalFileLink = join(workspace, 'ext-link.png')
  await symlink(outsidePng, externalFileLink)
  await expect(verifyImportFile('ext-link.png', sandbox, 1024 * 1024, signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_SANDBOX_DENIED' })

  const externalDirLink = join(workspace, 'ext-dir')
  await symlink(outside, externalDirLink)
  await expect(ensureExportDirectory('ext-dir/sub', sandbox, signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_SANDBOX_DENIED' })

  // Dangling symlink pointing outside
  const danglingLink = join(workspace, 'dangling-out')
  await symlink(join(outside, 'never-created'), danglingLink)
  await expect(ensureExportDirectory('dangling-out', sandbox, signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_SANDBOX_DENIED' })

  // Protected HUA_HOME/media directory even when under workspace
  const internalMedia = join(huaHome, 'media', 'shard.png')
  await writeFile(internalMedia, pngBytes)
  await expect(verifyImportFile('.hua-internal/media/shard.png', sandbox, 1024 * 1024, signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_SANDBOX_DENIED' })
  await expect(ensureExportDirectory('.hua-internal/media/out', sandbox, signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_SANDBOX_DENIED' })

  // Size limit & format mismatch checks
  await expect(verifyImportFile('clips/frame.png', sandbox, 10, signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_TOO_LARGE' })

  await writeFile(join(workspace, 'readme.txt'), 'ID3 plain text pretending to have ID3 prefix')
  await expect(verifyImportFile('readme.txt', sandbox, 1024 * 1024, signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_UNSUPPORTED_TYPE' })

  await writeFile(join(workspace, 'fake.mp4'), pngBytes)
  await expect(verifyImportFile('fake.mp4', sandbox, 1024 * 1024, signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_UNSUPPORTED_TYPE' })
})

it('denies export directory resolution when the Session sandbox mode is read-only', async () => {
  const { ctx, agent } = await makeFixture('read-only')
  const signal = new AbortController().signal
  await expect(resolveSessionSandbox(ctx, agent, 'write', signal))
    .rejects.toMatchObject({ code: 'HUA_MEDIA_SANDBOX_DENIED' })
  // Import only reads from the workspace and remains allowed within workspace bounds
  const readSandbox = await resolveSessionSandbox(ctx, agent, 'read', signal)
  expect(readSandbox.allowedRoots).toHaveLength(1)
})

it('streams progress lines to ctx.jobs and cancels cleanly when the job is killed', async () => {
  const { ctx, agent, workspace } = await makeFixture('workspace-write')
  const payload = Buffer.alloc(32 * 1024, 0x61)
  const sampleFile = join(workspace, 'big.bin')
  await writeFile(sampleFile, payload)
  const { dev, ino } = await stat(sampleFile, { bigint: true })
  const source = { canonicalPath: sampleFile, dev, ino, bytes: payload.byteLength }

  const exec = {
    callId: ToolCallId('call-progress'),
    rootCallId: ToolCallId('call-progress'),
    name: 'canvas_import_media',
    arguments: {},
    agent,
    token: Symbol('token') as ToolExecution['token'],
    signal: new AbortController().signal,
  } satisfies ToolExecution

  // Without a registered job controller, foreground execution falls back cleanly without throwing JOB_CONTROLLER_UNAVAILABLE.
  const fallbackLines: string[] = []
  const fallbackResult = await runMediaTransferJob(
    ctx,
    {
      kind: 'hua-media-import',
      label: '无控制器回退测试',
      exec,
      onProgress(progress) {
        fallbackLines.push(formatMediaTransferProgress(progress))
      },
    },
    async ({ jobId, report }) => {
      expect(jobId).toBeUndefined()
      report({ phase: 'importing', completedFiles: 1, totalFiles: 1, transferredBytes: 100, totalBytes: 100 })
      return 'ok'
    },
  )
  expect(fallbackResult).toBe('ok')
  expect(fallbackLines).toEqual(['1/1 (100%)'])

  // With an attached job controller, progress streams live into ctx.jobs and kill() cancels the stream.
  const detach = ctx.jobs.attachController('test-controller')
  onTestFinished(detach)
  const observed: string[] = []

  await expect(runMediaTransferJob(
    ctx,
    {
      kind: 'hua-media-import',
      label: '导入媒体测试',
      exec,
      onProgress(progress) {
        observed.push(formatMediaTransferProgress(progress))
      },
    },
    async ({ signal, jobId, report }) => {
      expect(jobId).toBeDefined()
      let transferred = 0
      const stream = openProgressReadStream(source, 4096, signal, chunkBytes => {
        transferred += chunkBytes
        report({
          phase: 'importing',
          completedFiles: 0,
          totalFiles: 1,
          transferredBytes: transferred,
          totalBytes: payload.byteLength,
          currentFile: 'big.bin',
        })
      })
      const reader = stream.getReader()
      const first = await reader.read()
      expect(first.done).toBe(false)
      expect(ctx.jobs.list(agent.session.id)[0]?.progress).toContain('0/1 · big.bin')
      ctx.jobs.kill(jobId!, agent.session.id, 'user stopped')
      await reader.read()
    },
  )).rejects.toMatchObject({ code: 'HUA_MEDIA_TRANSFER_CANCELLED' })

  expect(observed.length).toBeGreaterThan(0)
  expect(ctx.jobs.list(agent.session.id)[0]?.status).toBe('killed')
})

it('fails the stream when the verified file is replaced or keeps growing', async () => {
  const { ctx, agent, workspace } = await makeFixture()
  const { signal } = new AbortController()
  const sandbox = await resolveSessionSandbox(ctx, agent, 'read', signal)
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'green' } }).png().toBuffer()
  const file = join(workspace, 'render.png')
  const drain = async (source: Awaited<ReturnType<typeof verifyImportFile>>) => {
    const reported = vi.fn()
    const reader = openProgressReadStream(source, 4096, signal, () => {}, reported).getReader()
    await expect((async () => { while (!(await reader.read()).done); })()).rejects.toMatchObject({ code: 'HUA_MEDIA_FILE_CHANGED' })
    expect(reported).toHaveBeenCalledOnce()
  }

  await writeFile(file, png)
  const growing = await verifyImportFile('render.png', sandbox, 1024 * 1024, signal)
  await appendFile(file, 'more')
  await drain(growing)

  const replaced = await verifyImportFile('render.png', sandbox, 1024 * 1024, signal)
  await writeFile(join(workspace, 'other.png'), png)
  await rename(join(workspace, 'other.png'), file)
  await drain(replaced)
})

it('keeps the result when cancellation arrives after the transfer committed', async () => {
  const { ctx, agent } = await makeFixture()
  onTestFinished(ctx.jobs.attachController('test-controller'))
  const controller = new AbortController()
  const exec = {
    callId: ToolCallId('late-cancel'), rootCallId: ToolCallId('late-cancel'), name: 'canvas_export_media',
    arguments: {}, agent, token: Symbol('token') as ToolExecution['token'], signal: controller.signal,
  } satisfies ToolExecution
  await expect(runMediaTransferJob(ctx, { kind: 'hua-media-export', label: '导出', exec }, async () => {
    controller.abort()
    return 'done'
  })).resolves.toBe('done')
  expect(ctx.jobs.list(agent.session.id)[0]?.status).toBe('completed')
})
