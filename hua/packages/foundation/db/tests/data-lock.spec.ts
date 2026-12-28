import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { beforeEach, expect, it, onTestFinished } from 'vitest'
import * as db from '../src/index.ts'

let path: string
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), 'hua-data-lock-'))
  path = join(home, 'hua.db')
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

it('reports an unknown holder when its details are missing or damaged', async () => {
  const other = await claimElsewhere('web')
  expect(other.output).toBe('held')
  for (const content of ['', '{"program":"browser","pid":1}', '{"program":"cli"}']) {
    writeFileSync(`${path}.lock.json`, content)
    await expect(db.claimDataDirectory(path, 'cli')).rejects.toMatchObject({ holder: undefined })
  }
})
