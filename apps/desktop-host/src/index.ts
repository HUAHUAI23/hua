/** Launch the Desktop profile through the Web application and report its URL to Electron. */

import { delimiter, isAbsolute, join } from 'node:path'
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import type { PluginOperationRunId } from '@deepseek-ai/dsh-plugin-manager/diagnostic'
import { formatFatalDiagnostic } from './fatal-diagnostic.ts'
import { assertHuaProfileReady, claimDesktopData, formatProfileStartupDiagnostic, HuaDataStartupError, HuaProfileStartupError, loadDesktopProfile } from './hua-profile.ts'
import { loadLayeredEnv, reportSkippedBundles } from '@deepseek-ai/dsh-app-boot'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import { localDragResource } from './file-drag.ts'
import * as sharedTexture from './shared-texture.ts'

import { installDesktopUpdateTaskControl } from './update-tasks.ts'
import { installDesktopQuitInspection } from './quit-inspection.ts'
import { installPlatformSessionPublisher } from './platform-session.ts'
import { installOperationDiagnostics } from './operation-diagnostics.ts'
import { DesktopAuthenticationEnd, type DesktopSecretReceipt, receiveDesktopSecret } from './authentication.ts'
import * as DesktopAuthentication from '@deepseek-ai/dsh-host-authentication-desktop'

/** Exit deadline after the desktop shell disappears; shorter than the wait of a reopened application. */
const ORPHAN_EXIT_MS = 10_000

async function main(): Promise<void> {
  const runId = randomUUID() as PluginOperationRunId
  const authentication = receiveDesktopSecret(process)
  if (process.connected) process.send?.({ type: 'starting', runId }, (error) => {
    if (error !== null) authentication.dispose()
  })
  const send = (message: object): Promise<void> => new Promise((resolve, reject) => {
    if (!process.connected || process.send === undefined) { resolve(); return }
    process.send(message, (error) => { if (error === null) resolve(); else reject(error) })
  })
  try {
    await start(runId, authentication, send)
  } catch (error) {
    if (!(error instanceof DesktopAuthenticationEnd)) throw error
    if (error.kind === 'shutdown') await send({ type: 'shutdown-complete' })
    if (process.connected) process.disconnect()
  }
}

async function start(
  runId: PluginOperationRunId, authentication: DesktopSecretReceipt, send: (message: object) => Promise<void>,
): Promise<void> {
  const secret = await authentication.secret
  const { signal } = authentication
  signal.throwIfAborted()
  const runtimeDir = process.argv[2] as string
  const projectDir = process.argv[3] as string
  const { values, positionals: [pnpm, nodeBin] } = parseArgs({
    args: process.argv.slice(5),
    allowPositionals: true,
    options: { 'restore-backup': { type: 'string' }, 'frame-receiver-path': { type: 'string' } },
  })
  const receiverPath = values['frame-receiver-path']
  if (receiverPath !== undefined && !isAbsolute(receiverPath)) throw new Error('--frame-receiver-path must be absolute')
  // Set before the launch-environment snapshot and profile evaluation; empty means the payload sits beside the runtime directory.
  process.env.DSH_PRIMARY_RUNTIME = process.argv[4] || join(runtimeDir, '..', 'runtime', 'primary-runtime')
  const installAnchor = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  if (process.env.DSH_DESKTOP_HOST_STDERR === '1') process.stderr.write('dsh desktop host: profile load started\n')
  await claimDesktopData(projectDir, undefined, signal)
  signal.throwIfAborted()
  const profile = await loadDesktopProfile(projectDir, installAnchor, values['restore-backup'], signal)
  signal.throwIfAborted()
  if (process.env.DSH_DESKTOP_HOST_STDERR === '1') {
    process.stderr.write(formatProfileStartupDiagnostic(profile, installAnchor))
  }
  reportSkippedBundles('dsh', profile)
  assertHuaProfileReady(profile)
  if (process.env.DSH_DESKTOP_HOST_STDERR === '1') {
    process.stderr.write(`dsh desktop host: profile startup started (${profile.name})\n`)
  }
  const application = runProfile({
    environment: loadLayeredEnv('dsh'),
    profile: profile.name === 'hua' ? 'hua' : 'desktop',
    resolvedProfile: { profile, installAnchor },
    patchFiles: profile.name === 'hua' && process.env.HUA_MODEL_MODE === 'mock'
      && process.env.HUA_DESKTOP_MODEL_PATCH ? [process.env.HUA_DESKTOP_MODEL_PATCH] : [],
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
    ...(pnpm === undefined ? {} : {
      packageManager: {
        command: process.execPath,
        args: ['--expose-internals', pnpm],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
          PATH: `${nodeBin ?? ''}${delimiter}${process.env.PATH ?? ''}`,
        },
      },
    }),
  })
  let stopping: Promise<void> | undefined
  const dragReads = new Map<number, AbortController>()
  const dragTasks = new Set<Promise<void>>()
  const control: {
    updateTasks?: ReturnType<typeof installDesktopUpdateTaskControl>
    quitInspection?: ReturnType<typeof installDesktopQuitInspection>
  } = {}
  const stop = (): Promise<void> => stopping ??= (async () => {
    for (const abort of dragReads.values()) abort.abort()
    await Promise.allSettled(dragTasks)
    // Startup failure is reported by main; shutdown only owns a tree that booted.
    const running = await application.catch(() => undefined)
    await running?.shutdown.shutdown(0)
    await send({ type: 'shutdown-complete' })
    if (process.connected) process.disconnect()
    // A handle a disposed plugin left open would otherwise keep the Host alive past the shell's graceful
    // deadline; a startup failure keeps its own diagnostic exit.
    if (running !== undefined) process.exit()
  })()
  process.on('message', (message: unknown) => {
    if (typeof message !== 'object' || message === null || !('type' in message)) return
    if (message.type === 'shutdown') { void stop(); return }
    if (message.type === 'file-drag-cancel') {
      if ('requestId' in message && typeof message.requestId === 'number') dragReads.get(message.requestId)?.abort()
      return
    }
    if (message.type === 'file-drag-resource') {
      if (!('requestId' in message) || typeof message.requestId !== 'number' || !Number.isSafeInteger(message.requestId)
        || !('address' in message) || typeof message.address !== 'string') return
      const { requestId, address } = message
      const abort = new AbortController()
      dragReads.set(requestId, abort)
      const task = (async () => {
        try {
          if (stopping !== undefined) throw new Error('Host stopping')
          const { ctx } = await application
          const resource = await localDragResource(ctx, address, abort.signal)
          await send({ type: 'file-drag-resource', requestId, resource })
        } catch (error) {
          if (!abort.signal.aborted) console.error(error)
          await send({ type: 'file-drag-resource', requestId, resource: null, error: 'File drag resource unavailable' })
        } finally { dragReads.delete(requestId) }
      })().catch((error: unknown) => { console.error(error) })
      dragTasks.add(task)
      void task.finally(() => { dragTasks.delete(task) })
      return
    }
    if (message.type === 'quit-inspection') {
      if (!('requestId' in message) || !Number.isSafeInteger(message.requestId)) return
      const requestId = message.requestId
      void (async () => {
        try {
          if (stopping !== undefined || control.quitInspection === undefined) throw new Error('desktop quit: Host is unavailable')
          const inspection = await control.quitInspection()
          await send({ type: 'quit-inspection', requestId, ...inspection })
        } catch (error) {
          // The shell treats an unknown state as interruptible work and asks before quitting.
          await send({ type: 'quit-inspection', requestId, activeTasks: true, scheduledTasks: false,
            error: error instanceof Error ? error.message : String(error) })
        }
      })().catch((error: unknown) => { console.error(error) })
      return
    }
    if (message.type !== 'update-tasks' || !('requestId' in message) || !Number.isSafeInteger(message.requestId)
      || !('action' in message) || !['inspect', 'lock', 'unlock', 'confirm-startup'].includes(String(message.action))) return
    void (async () => {
      try {
        if (stopping !== undefined || control.updateTasks === undefined) throw new Error('desktop update: Host is unavailable')
        if (message.action === 'confirm-startup') {
          if (profile.name === 'hua') {
            const { confirmHuaStartup } = await import('@hua/hua-base/migrations')
            const version = process.env.DSH_CLIENT_VERSION
            if (!version || !canPublish()) throw new Error('desktop update: startup unavailable')
            confirmHuaStartup(version)
          }
          await send({ type: 'update-tasks', requestId: message.requestId, blockers: [] })
          return
        }
        const blockers = await control.updateTasks(message.action as 'inspect' | 'lock' | 'unlock')
        await send({ type: 'update-tasks', requestId: message.requestId, blockers })
      } catch (error) {
        await send({ type: 'update-tasks', requestId: message.requestId, blockers: [],
          error: error instanceof Error ? error.message : String(error) })
      }
    })().catch((error: unknown) => { console.error(error) })
  })
  // A crashed shell cannot escalate termination, and this process keeps the data directory locked until it exits.
  const onShellDisconnect = (): void => {
    setTimeout(() => { process.exit(1) }, ORPHAN_EXIT_MS).unref()
    void stop()
  }
  const onAuthenticationEnd = (): void => { if (process.connected) void stop(); else onShellDisconnect() }
  authentication.signal.addEventListener('abort', onAuthenticationEnd, { once: true })
  if (authentication.signal.aborted) onAuthenticationEnd()
  process.once('disconnect', onShellDisconnect)
  const { ctx } = await application
  if (process.env.DSH_DESKTOP_HOST_STDERR === '1') process.stderr.write('dsh desktop host: profile startup completed\n')
  if (process.env.DSH_DESKTOP_HOST_STDERR === '1' && profile.name === 'hua') {
    const services = ['huaDb', 'canvas', 'canvasYjs']
      .map(name => `${name}=${String(ctx.get(name) !== undefined)}`)
      .join(' ')
    process.stderr.write(`dsh desktop host: huaServices ${services}\n`)
  }
  const canPublish = (): boolean => stopping === undefined && process.connected && !authentication.signal.aborted
  if (!canPublish()) return
  ctx.effect(() => () => {
    authentication.signal.removeEventListener('abort', onAuthenticationEnd)
    authentication.dispose()
  }, 'desktop-host: authentication channel')
  installOperationDiagnostics(ctx, record => send({ type: 'plugin-operation', record }), 32, runId)
  control.updateTasks = installDesktopUpdateTaskControl(ctx)
  control.quitInspection = installDesktopQuitInspection(ctx)
  if (receiverPath !== undefined) ctx.provide('desktopFrameReceiver', { path: receiverPath })
  await ctx.plugin(sharedTexture)
  installPlatformSessionPublisher(ctx, (session) => {
    if (process.connected) process.send?.({ type: 'platform-session', session })
  })
  await ctx.plugin(DesktopAuthentication, { readSecret: () => secret }).await()
  if (!canPublish()) return
  const admission = ctx.connection.authentication.authenticate({
    headers: { cookie: `dsh-desktop-session=${secret}` },
  })
  if ('rejection' in admission) throw new Error('Desktop authentication provider did not accept its startup credential')
  const url = `${ctx.webServer.protocol}//127.0.0.1:${String(ctx.webServer.port)}/`
  const injections = ctx.webServer.collectIndexInjections(admission.peer)
  if (!canPublish()) return
  process.send?.({ type: 'ready', url, injections }, (error) => { if (error !== null) console.error(error) })
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    // The shell receives the complete inspected error here, not through stderr:
    // stderr bytes and this IPC message race, and the shell reports the first
    // failure it sees.
    const diagnostic = formatFatalDiagnostic(error)
    if (process.connected) process.send?.({ type: 'fatal', message, diagnostic,
      ...(error instanceof HuaDataStartupError ? error.failure : {}),
      ...(error instanceof HuaProfileStartupError ? { failureKind: error.failureKind } : {}),
    }, (error) => { if (error !== null) console.error(error) })
    console.error(error)
    process.exitCode = 1
    if (process.connected) process.disconnect()
  })
}
