import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { planDataRestart } from '../src/recovery.ts'
import * as db from '../src/index.ts'

let path: string
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), 'hua-data-lock-'))
  path = join(home, 'data', 'hua.db')
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
})

/** 在另一个进程中尝试独占同一目录。 */
async function claimElsewhere(program: db.DataProgram) {
  const child = spawn(process.execPath,
    ['--import', 'tsx/esm', fileURLToPath(new URL('./data-lock-holder.ts', import.meta.url)), path, program],
    { stdio: ['ignore', 'pipe', 'inherit'] })
  const exited = once(child, 'exit')
  onTestFinished(async () => {
    child.kill('SIGKILL')
    await exited
  })
  const [output] = await once(child.stdout, 'data') as [Buffer]
  return {
    pid: child.pid, output: output.toString(),
    crash: async () => {
      child.kill('SIGKILL')
      await exited
    },
  }
}

async function mountPlugin() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(db, db.Config({ path }))
  return ctx
}

it('refuses to move data if another process claimed it while the recovery dialog was open', async () => {
  const plan = planDataRestart(dirname(path))
  const holder = await claimElsewhere('web')
  expect(holder.output).toBe('held')
  expect(plan.run()).toEqual({ status: 'busy' })
  expect(existsSync(plan.archive)).toBe(false)
})

it('refuses a second process without touching the database, and is free again as soon as the holder is killed', async () => {
  const task = await claimElsewhere('cli')
  expect(task.output).toBe('held')
  // 命令行任务可能运行很久，即使允许等待也立即报告。
  const started = Date.now()
  await expect(db.claimDataDirectory(path, 'desktop', 60_000)).rejects.toMatchObject({
    code: 'HUA_DB_IN_USE', holder: { program: 'cli', pid: task.pid },
  })
  expect(Date.now() - started).toBeLessThan(5_000)
  await expect(mountPlugin()).rejects.toThrow(/in use by cli/)
  expect(existsSync(path)).toBe(false)

  await task.crash()
  const release = await db.claimDataDirectory(path, 'desktop')
  release()
})

it('waits for the Host left behind by a crashed desktop shell', async () => {
  const previous = await claimElsewhere('desktop')
  await expect(db.claimDataDirectory(path, 'desktop')).rejects.toBeInstanceOf(db.HuaDataInUseError)
  const claim = db.claimDataDirectory(path, 'desktop', 30_000)
  await previous.crash()
  const release = await claim
  release()
})

it('shares the lock inside one process and frees it with the last user', async () => {
  const release = await db.claimDataDirectory(path, 'desktop')
  const ctx = await mountPlugin()
  expect((await claimElsewhere('cli')).output).toBe(`refused:${String(process.pid)}`)
  release()
  release()
  expect((await claimElsewhere('cli')).output).toBe(`refused:${String(process.pid)}`)
  await ctx.fiber.dispose()
  expect((await claimElsewhere('cli')).output).toBe('held')
})

it('closes only the failed registration and releases the last lock when the original service stops', async () => {
  const ctx = await mountPlugin()
  const close = vi.spyOn(db.HuaDatabase.prototype, 'close')
  onTestFinished(() => { close.mockRestore() })
  await expect(ctx.plugin(db, db.Config({ path }))).rejects.toThrow(/huaDb/)
  expect(close).toHaveBeenCalledOnce()
  expect(ctx.huaDb.read(sql => sql.get('SELECT 1 AS alive'))).toMatchObject({ alive: 1 })
  expect((await claimElsewhere('cli')).output).toBe(`refused:${String(process.pid)}`)
  await ctx.fiber.dispose()
  expect(close).toHaveBeenCalledTimes(2)
  expect((await claimElsewhere('cli')).output).toBe('held')
})

it('cancels a pending lock and does not claim the directory after the holder exits', async () => {
  const other = await claimElsewhere('web')
  const controller = new AbortController()
  const waiting = db.claimDataDirectory(path, 'desktop', 30_000, controller.signal)
  controller.abort()
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  await other.crash()
  await expect(db.claimDataDirectory(path, 'desktop', 0, controller.signal)).rejects.toBe(controller.signal.reason)
  expect(existsSync(path)).toBe(false)
  expect((await claimElsewhere('desktop')).output).toBe('held')
})

it('reports an unknown holder when its details are missing or damaged', async () => {
  const other = await claimElsewhere('web')
  expect(other.output).toBe('held')
  for (const content of ['', '{"program":"browser","pid":1}', '{"program":"cli"}']) {
    writeFileSync(`${path}.lock.json`, content)
    await expect(db.claimDataDirectory(path, 'cli')).rejects.toMatchObject({ holder: undefined })
  }
})
