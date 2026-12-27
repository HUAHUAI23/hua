import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { CrashReportInput } from '../src/crash-report.ts'
import { ProcessExitError, renderDiagnostic, type DiagnosticContext } from '../src/diagnostics/record.ts'
import { saveDiagnostic } from '../src/diagnostics/store.ts'

vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof import('node:os')>(),
  userInfo: () => ({ username: '测试 用户', homedir: '/home/测试 用户' }),
}))

const input: CrashReportInput = {
  time: new Date('2026-12-15T01:02:03Z'), source: 'main', phase: 'startup',
  app: { name: 'MARK-name', version: '1.2.3', platform: 'win32', arch: 'x64', locale: 'zh-CN', electron: '41.0.0', node: '24.0.0' },
  rendererConsole: ['MARK-console'], hostDiagnostic: 'MARK-stderr', error: null,
}
const context: DiagnosticContext = {
  root: '/opt/Hua', username: '张三', home: '/home/张三', osVersion: '10.0', memoryBytes: 7 * 2 ** 30,
  freeBytes: 31 * 2 ** 30, channel: 'stable', cloud: 'staging', commit: 'abcdef0',
}

it.each(['张三', 'Jane Smith'])('omits private data and external paths for %s', (username) => {
  const home = 'C:\\Users\\' + username
  const root = home + '\\Hua Desktop'
  const error = Object.assign(new Error('MARK-prompt MARK-reply MARK-canvas MARK-document MARK-script MARK-media', {
    cause: new Error('MARK-key MARK-token MARK-auth-code MARK-cookie https://MARK-signed-url'),
  }), {
    name: 'MARK-class', code: 'MARK-code', headers: 'MARK-headers', env: 'MARK-env',
    payment: 'MARK-order MARK-amount MARK-method MARK-qr MARK-transaction',
    identity: 'MARK-account MARK-phone MARK-nickname MARK-device MARK-hostname',
    stack: [
      'Error: MARK-prompt', '    at MARK-function (' + root + '\\lib\\main.js:12:7)',
      '    at ' + home + '\\MARK-private.js:4:1', '    at ' + root + '-copy\\MARK-other.js:5:2',
      '    at ' + root + '\\..\\MARK-escape.js:6:3', '    at node:internal/MARK-native:7:4',
    ].join('\n'),
  })
  const tasks = { running: 2, 'MARK-task-id': 3 }
  const plugins = { failedBuiltins: ['canvas'], thirdPartyCount: 1, thirdPartyIds: ['MARK-plugin'] }
  const result = renderDiagnostic({ ...input, error }, {
    ...context, home, root, username, tasks, plugins,
    database: { migrations: [{ module: 'tasks', version: 1 }], quickCheck: true, bytes: 200 },
    update: { phase: 'error', version: '2.0.0', percent: 42, downloadFailure: 'space', message: 'MARK-update', technicalDetails: 'MARK-log' },
  })
  if (!result.ok) throw new Error('Unexpected rejection')
  expect(result.text).not.toContain('MARK')
  expect(result.text).not.toContain(username)
  expect(JSON.parse(result.text)).toEqual({
    app: { version: '1.2.3', electron: '41.0.0', node: '24.0.0', channel: 'stable', cloud: 'staging', commit: 'abcdef0' },
    system: { platform: 'win32', arch: 'x64', locale: 'zh-CN', version: '10.0', memory: '<8 GiB', freeDisk: '<32 GiB' },
    failure: { time: input.time.toISOString(), source: 'main', phase: 'startup',
      frames: ['lib/main.js:12', '<external>', '<external>', '<external>', '<external>'] },
    tasks: { running: 2 }, plugins: { failedBuiltins: ['canvas'], thirdPartyCount: 1 },
    database: { migrations: [{ module: 'tasks', version: 1 }], quickCheck: true, size: '<0.125 GiB' },
    update: { phase: 'error', from: '1.2.3', to: '2.0.0', category: 'space', percent: 42 }, description: '',
  })
})

it('keeps application file URLs, known error classes and codes', () => {
  const error = Object.assign(new TypeError('MARK-message'), {
    code: 'ENOENT', stack: 'TypeError: MARK-message\n    at file:///opt/Hua/dist/main.mjs:42:3\n    at /tmp/MARK-file:1:1',
  })
  const result = renderDiagnostic({ ...input, error }, context, '启动失败')
  if (!result.ok) throw new Error('Unexpected rejection')
  expect(JSON.parse(result.text)).toMatchObject({
    description: '启动失败', failure: { name: 'TypeError', code: 'ENOENT', frames: ['dist/main.mjs:42', '<external>'] },
  })
})

it('does not interpret a multiline error message as an application frame', () => {
  const error = new Error('failure\n    at /opt/Hua/MARK-private.js:1:1')
  const result = renderDiagnostic({ ...input, error }, context)
  if (!result.ok) throw new Error('Unexpected rejection')
  expect(result.text).not.toContain('MARK')
})

it.each(['li', 'an', 'ma', 'app', 'node', 'stable', '1'])('allows fixed fields and partial matches for %s', (username) => {
  const error = Object.assign(new Error(), { stack: 'Error\n    at /opt/Hua/lib/main.js:1:2' })
  expect(renderDiagnostic({ ...input, error }, { ...context, username }).ok).toBe(true)
})

it.each(['node_modules/@deepseek-ai/dsh-core/lib/index.js', 'lib/task-runner.js', 'lib/disk-space.js'])(
  'keeps async application frame %s', (file) => {
    const error = Object.assign(new Error(), { code: 'ECONNREFUSED', stack: 'Error\n    at async file:///opt/Hua/' + file + ':8:4' })
    const result = renderDiagnostic({ ...input, error }, context)
    if (!result.ok) throw new Error('Unexpected rejection')
    expect(JSON.parse(result.text)).toMatchObject({ failure: { code: 'ECONNREFUSED', frames: [file + ':8'] } })
  })

it.each(['task-1 卡住', 'disk-full 错误', '时区 Asia/Shanghai'])('allows description %s', (description) => {
  expect(renderDiagnostic(input, context, description).ok).toBe(true)
})

it.each(['张三', 'li', 'Jane Smith'])('blocks %s next to Chinese text at its UTF-16 offsets', (username) => {
  const facts = { ...context, username }
  expect(renderDiagnostic(input, facts, `我的用户名是${username}，启动失败`)).toEqual({
    ok: false, field: 'description', start: 6, end: 6 + username.length,
  })
  expect(renderDiagnostic(input, facts, `🚩用户${username}启动失败`)).toEqual({
    ok: false, field: 'description', start: 4, end: 4 + username.length,
  })
})

it('blocks whole usernames in external fields and reports the complete match after a partial match', () => {
  const facts = { ...context, username: 'li' }
  expect(renderDiagnostic(input, facts, 'lib/LI/file')).toEqual({ ok: false, field: 'description', start: 4, end: 6 })
  const error = Object.assign(new Error(), { stack: 'Error\n    at /opt/Hua/lib/li/main.js:8:4' })
  expect(renderDiagnostic({ ...input, error }, facts)).toMatchObject({ ok: false, field: 'record' })
  expect(renderDiagnostic(input, { ...facts, plugins: { failedBuiltins: ['li'], thirdPartyCount: 0 } })).toMatchObject({ ok: false })
  expect(renderDiagnostic(input, { ...facts, database: {
    migrations: [{ module: 'li', version: 1 }], quickCheck: true, bytes: 0,
  } })).toMatchObject({ ok: false })
})

it.each(['sk-MARK', 'ASIAMARK1234', 'AKIAMARK1234', 'AIzaMARK1234', 'eyJabc.def.ghi', 'test@example.com', '13800138000', '张三', '/opt/private'])(
  'blocks %s in the description and in the final record without echoing it', (value) => {
    const facts = { ...context, home: '/opt/private' }
    expect(renderDiagnostic(input, facts, '前缀 ' + value)).toEqual({
      ok: false, field: 'description', start: 3, end: 3 + value.length,
    })
    expect(renderDiagnostic(input, { ...facts, osVersion: value })).toMatchObject({ ok: false, field: 'record' })
  })

it('rotates only sanitized records and skips rejected writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hua-diagnostic-'))
  try {
    await writeFile(join(directory, 'diagnostic-other.json'), 'MARK-private')
    await writeFile(join(directory, 'crash-test.log'), 'MARK-private')
    const app = { ...input.app, locale: '测试 用户' }
    expect(await saveDiagnostic(directory, { ...input, app }, context)).toBe(false)
    expect(await readdir(directory)).toHaveLength(2)
    const error = new ProcessExitError('MARK-stderr', 23)
    for (let i = 0; i < 11; i++) {
      const time = new Date(input.time.getTime() + i)
      expect(await saveDiagnostic(directory, { ...input, time, error }, context)).toBe(true)
    }
    const files = await readdir(directory)
    expect(files).toHaveLength(12)
    expect(files).toEqual(expect.arrayContaining(['diagnostic-other.json', 'crash-test.log']))
    const first = files.filter(file => /^diagnostic-\d/u.test(file)).sort()[0]!
    const text = await readFile(join(directory, first), 'utf8')
    expect(text).not.toContain('MARK')
    expect(JSON.parse(text)).toMatchObject({ failure: {
      source: 'main', phase: 'startup', exitCode: 23, time: new Date(input.time.getTime() + 1).toISOString(),
    } })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
