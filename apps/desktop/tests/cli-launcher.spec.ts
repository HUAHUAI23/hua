/** Installed launcher scripts preserve terminal invocation through a minimal runtime fixture. */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { brand } from '../src/brand.ts'
import { startCredentialAcceptance } from '../scripts/smoke-cli-credentials.ts'
import { prepareDesktopCli } from '../scripts/prepare-cli.ts'

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-cli-launcher-')))
  const children: ChildProcessWithoutNullStreams[] = []
  const exits: Promise<unknown>[] = []
  onTestFinished(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    await Promise.allSettled(exits)
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const application = join(root, 'Application 中文 with spaces.app')
  const platform = process.platform === 'win32' ? 'win32' : 'darwin'
  const resources = join(application, ...platform === 'darwin' ? ['Contents', 'Resources'] : ['resources'])
  const cli = join(resources, 'runtime', 'cli')
  prepareDesktopCli(cli, platform)
  const electron = join(application, ...platform === 'darwin' ? ['Contents', 'MacOS', brand.productName] : [`${brand.productName}.exe`])
  mkdirSync(dirname(electron), { recursive: true })
  if (platform === 'win32') copyFileSync(process.execPath, electron)
  else symlinkSync(process.execPath, electron)
  const entry = join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(join(dirname(entry), 'package.json'), '{"type":"module"}\n')
  writeFileSync(entry, [
    'const chunks = []',
    'for await (const chunk of process.stdin) chunks.push(chunk)',
    "process.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), value: process.env.DSH_CLI_TEST_VALUE, nodeMode: process.env.ELECTRON_RUN_AS_NODE, input: Buffer.concat(chunks).toString('hex') }))",
    "process.stderr.write('separate stderr\\n')",
    'process.exitCode = 23',
    '',
  ].join('\n'))
  const command = join(cli, 'bin', platform === 'win32' ? 'dsh.cmd' : 'dsh')
  function start(args: string[], executable = command) {
    // cmd fixture inputs contain no metacharacters; POSIX cases exercise literal expansion characters separately.
    const child = platform === 'win32'
      ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${executable}" ${args.map(value => `"${value}"`).join(' ')}"`], {
        cwd: root, env: { ...process.env, DSH_CLI_TEST_VALUE: 'kept' }, stdio: 'pipe', windowsVerbatimArguments: true,
      })
      : spawn(executable, args, { cwd: root, env: { ...process.env, DSH_CLI_TEST_VALUE: 'kept' }, stdio: 'pipe' })
    children.push(child)
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    exits.push(closed)
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (text: string) => { stdout += text })
    child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr += text })
    return { child, closed, stdout: () => stdout, stderr: () => stderr }
  }
  return { root, command, start, resources, entry }
}

it('preserves common arguments, cwd, environment, binary input, stderr and exit status', async () => {
  const f = fixture()
  const args = ['plugin', '--profile', 'desktop', 'hello world', '中文 🚀', '']
  const run = f.start(args)
  const input = Buffer.from([0, 1, 10, 255])
  run.child.stdin.end(input)
  expect(await run.closed, run.stderr()).toBe(23)
  expect(JSON.parse(run.stdout())).toEqual({ args, cwd: f.root, value: 'kept', nodeMode: '1', input: input.toString('hex') })
  expect(run.stderr()).toBe('separate stderr\n')
})

it.skipIf(process.platform === 'win32')('resolves chained command symlinks without expanding argument contents', async () => {
  const f = fixture()
  const link = join(f.root, 'command-link')
  const command = join(f.root, 'dsh')
  symlinkSync(relative(f.root, f.command), link)
  symlinkSync(link, command)
  const args = ['quote"inside', 'trailing\\', '%PATH%', '$HOME', '`literal`', '']
  const run = f.start(args, command)
  run.child.stdin.end()
  expect(await run.closed, run.stderr()).toBe(23)
  expect(JSON.parse(run.stdout())).toMatchObject({ args, cwd: f.root, nodeMode: '1' })
})

it('uses the desktop Host without a grant and starts a credential process only for authorized standalone tasks', async () => {
  const { root, resources, entry } = fixture()
  const db = new DatabaseSync(join(root, 'hua.db'))
  try {
    db.exec('CREATE TABLE hua_connections (id TEXT, record_json TEXT)')
    db.prepare('INSERT INTO hua_connections VALUES (?, ?)').run('local', JSON.stringify({ kind: 'llm' }))
  } finally {
    db.close()
  }
  const key = 'disposable-test-credential'
  const cli = await startCredentialAcceptance(resources, root, key)
  try {
    await fetch(`${cli.baseUrl}/models`).then(response => response.text())
    mkdirSync(join(root, 'profiles', 'hua'), { recursive: true })
    const submit = (value: string, { reader = false, count = 1, denied = false } = {}) => {
      writeFileSync(entry, `
        import { readFileSync } from 'node:fs'
        import { spawn } from 'node:child_process'
        import { once } from 'node:events'
        import { join } from 'node:path'
        const settings = JSON.parse(readFileSync(join(process.env.HUA_HOME, 'profiles', 'hua', 'cordis.patch.yml')))
        if (settings[0].config.provider !== 'hua-local' || process.argv.slice(2).join(' ') !== 'hua-run --json ping') process.exit(9)
        if (${reader}) {
          const child = spawn(process.execPath, ['-e', '', '--', '--hua-cli-credentials'], { stdio: 'ignore' })
          await once(child, 'close')
        }
        for (let index = 0; index < ${count}; index++) {
          const response = await fetch('${cli.baseUrl}/chat/completions', {
            method: 'POST', headers: { authorization: 'Bearer ${value}' },
          })
          console.log(await response.text())
        }
        if (${denied}) {
          console.error('允许命令行使用已保存的密钥')
          process.exitCode = 1
        }
      `)
    }
    submit(key, { reader: true })
    await cli.check('authorized')
    await expect(cli.check('busy')).rejects.toThrow('unexpected credential process')
    submit(key)
    await cli.check('busy')
    await expect(cli.check('authorized')).rejects.toThrow('unexpected credential process')
    submit(key, { count: 2 })
    await expect(cli.check('busy')).rejects.toThrow('requests 2')
    writeFileSync(entry, "console.error('hua-run: 桌面版运行时不能加载 --patch'); process.exitCode = 3")
    await expect(cli.check('busy')).rejects.toThrow(/exit 3, requests 0.*hua-run: 桌面版运行时不能加载 --patch/u)
    writeFileSync(entry, `
      console.error("CHILD_PROCESS 42: spawn { envPairs: ['PRIVATE=hidden'] }")
      console.error('hua-run: 工作区目录已更改，请核对 --workspace。')
      process.exitCode = 1
    `)
    const failed = cli.check('busy')
    await expect(failed).rejects.toThrow(/exit 1, requests 0.*hua-run: 工作区目录已更改/u)
    await expect(failed).rejects.not.toThrow('hidden')
    submit('wrong')
    await expect(cli.check('busy')).rejects.toThrow('expected one authenticated task')
    submit(key, { denied: true })
    await expect(cli.check('revoked')).rejects.toThrow('expected revoked refusal')
    writeFileSync(entry, `console.error('hua-run: Bearer ${key}'); process.exitCode = 1`)
    const leaked = cli.check('revoked')
    await expect(leaked).rejects.toThrow('disclosed the saved key')
    await expect(leaked).rejects.not.toThrow(key)
    writeFileSync(entry, "console.error('允许命令行使用已保存的密钥'); process.exitCode = 1")
    await cli.check('revoked')
  } finally {
    await cli.close()
  }
})
