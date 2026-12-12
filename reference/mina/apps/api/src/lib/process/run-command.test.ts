import { describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync } from 'node:fs'
import { ProcessMemoryLimitError, runBoundedCommand } from './run-command'

describe('bounded subprocess execution', () => {
  test('kills a child ignoring SIGTERM and waits for it to exit before releasing the caller', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mina-command-test-'))
    const pidPath = join(dir, 'pid')
    const controller = new AbortController()
    const work = runBoundedCommand(process.execPath, ['--no-env-file', '-e',
      'process.on("SIGTERM", () => {}); await Bun.write(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)', pidPath],
      { signal: controller.signal, timeoutMs: 3_000, killGraceMs: 20 })
    // Observe rejection before triggering abort, then assert after the child has stopped.
    const outcome = work.then(() => undefined, error => error as Error)
    try {
      let pid = 0
      for (let i = 0; i < 100 && !pid; i++) {
        pid = Number(await readFile(pidPath, 'utf8').catch(() => '0'))
        if (!pid) await Bun.sleep(5)
      }
      expect(pid).toBeGreaterThan(0)
      controller.abort(new Error('stop synthetic child'))
      expect((await outcome)?.message).toBe('stop synthetic child')
      expect(() => process.kill(pid, 0)).toThrow()
    } finally { controller.abort(); await work.catch(() => undefined); await rm(dir, { recursive: true, force: true }) }
  })

  test('times out silent children and catches missing executables', async () => {
    await expect(runBoundedCommand(process.execPath, ['--no-env-file', '-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 30 }))
      .rejects.toMatchObject({ name: 'TimeoutError' })
    await expect(runBoundedCommand('/nonexistent/mina-synthetic-command', [], { timeoutMs: 1_000 })).rejects.toThrow()
  })

  test.skipIf(!existsSync('/proc/self/status'))('stops a child that grows past its memory budget and reports the peak of one that does not', async () => {
    const grow = 'const keep = []; setInterval(() => keep.push(Buffer.alloc(32 * 1024 * 1024, 1)), 20)'
    const error = await runBoundedCommand(process.execPath, ['--no-env-file', '-e', grow], { timeoutMs: 10_000, maxRssBytes: 160 * 1024 * 1024 })
      .then(() => undefined, failure => failure as Error)
    expect(error).toBeInstanceOf(ProcessMemoryLimitError)
    const stats = await runBoundedCommand(process.execPath, ['--no-env-file', '-e', 'await Bun.sleep(400)'], { timeoutMs: 10_000 })
    expect(stats.peakRssBytes).toBeGreaterThan(0)
  })

  test.skipIf(process.platform !== 'linux')('runs a child at the requested niceness', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mina-command-test-'))
    const out = join(dir, 'nice')
    try {
      await runBoundedCommand(process.execPath, ['--no-env-file', '-e',
        'await Bun.sleep(150); await Bun.write(process.argv[1], String(require("node:os").getPriority()))', out], { timeoutMs: 10_000, niceness: 10 })
      expect(Number(await readFile(out, 'utf8'))).toBe(10)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})
