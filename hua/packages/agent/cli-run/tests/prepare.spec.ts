import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as migrations from '@hua/hua-base/migrations'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as bridge from '../src/bridge.ts'
import { EXIT_IN_USE, PREPARED_ENVIRONMENT, prepareHuaRun } from '../src/prepare.ts'

vi.mock('@hua/hua-base/migrations', { spy: true })

const directory = process.cwd()
let root: string
let home: string
let workspace: string
let stdout: string
let stderr: string
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'hua-run-prepare-')))
  home = join(root, 'home')
  workspace = join(root, '雾港')
  mkdirSync(home)
  mkdirSync(workspace)
  vi.stubEnv('HUA_HOME', home)
  vi.stubEnv('DSH_HOME', undefined)
  vi.stubEnv('HUA_CLOUD_ENVIRONMENT', 'development')
  vi.stubEnv(PREPARED_ENVIRONMENT, undefined)
  vi.mocked(migrations.claimHuaData).mockReset().mockResolvedValue(() => {})
  stdout = stderr = ''
  vi.spyOn(process.stdout, 'write').mockImplementation(text => { stdout += String(text); return true })
  vi.spyOn(process.stderr, 'write').mockImplementation(text => { stderr += String(text); return true })
})
afterEach(() => {
  process.chdir(directory)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('进入工作区，建立全新数据库，--patch 仍按原目录解析', async () => {
  process.chdir(root)
  await expect(prepareHuaRun(['--workspace', '雾港', '画图'], ['extra.yml'])).resolves.toEqual({ patches: [join(root, 'extra.yml')] })
  expect(process.cwd()).toBe(workspace)
  expect(process.env).toMatchObject({ HUA_HOME: home, DSH_HOME: join(home, 'dsh'), HUA_CLOUD_ENVIRONMENT: 'none', [PREPARED_ENVIRONMENT]: String(process.pid) })
  expect(migrations.claimHuaData).toHaveBeenCalledExactlyOnceWith('cli')
  expect(migrations.huaDatabaseReady()).toBe(true)
})

it('沿用桌面版的配置和关闭状态，不带入用户插件和由命令行控制的行', async () => {
  mkdirSync(join(home, 'profiles/hua'), { recursive: true })
  writeFileSync(join(home, 'profiles/hua/cordis.patch.yml'), `
- id: hua-policy
  config: { autonomy: full_auto }
- id: hua-gen-tasks
  config: { globalConcurrency: 2, recoverOnStartup: true }
- id: hua-flows
  config: { groupConcurrency: 3 }
- id: tool-web
  disabled: true
- id: tool-shell
  disabled: false
- id: webserver
  config: { port: 80 }
- id: hua-run
  disabled: true
- insert:
    - id: user-plugin
      name: user-plugin
`)
  const result = await prepareHuaRun(['--workspace', workspace, '画图'], ['/extra.yml'])
  const settings = join(home, 'cli/desktop-settings.yml')
  expect(result).toEqual({ patches: [settings, '/extra.yml'] })
  const text = readFileSync(settings, 'utf8')
  expect(text).toContain('autonomy: full_auto')
  expect(text).toContain('globalConcurrency: 2')
  expect(text).toContain('groupConcurrency: 3')
  expect(text.match(/recoverOnStartup: false/gu)).toHaveLength(2)
  expect(text).toMatch(/id: tool-web\s+disabled: true/u)
  expect(text).not.toMatch(/tool-shell|webserver|hua-run|user-plugin/u)
  if (process.platform !== 'win32') expect(statSync(settings).mode & 0o777).toBe(0o600)
})

it.each([
  [['--json'], 1, '缺少任务'],
  [['--json', '--workspace', '/不存在', '画图'], 1, '无法打开工作区 /不存在（ENOENT）'],
  [['--json', '--workspace', import.meta.filename, '画图'], 1, '工作区不是目录'],
])('参数或工作区有误时不占用数据目录 %j', async (args, exitCode, message) => {
  const tty = process.stdin.isTTY
  process.stdin.isTTY = true
  try {
    await expect(prepareHuaRun(args, [])).resolves.toEqual({ exitCode })
  } finally {
    process.stdin.isTTY = tty
  }
  expect(JSON.parse(stdout)).toEqual({ type: 'error', message: expect.stringContaining(message) as unknown })
  expect(stderr).toContain(message)
  expect(migrations.claimHuaData).not.toHaveBeenCalled()
})

it('Windows 短目录名按桌面 Host 的原生路径交接，保留原始命令参数', async () => {
  const alias = join(root, 'WORKSP~1')
  mkdirSync(alias)
  vi.spyOn(realpathSync, 'native').mockReturnValueOnce(workspace)
  vi.mocked(migrations.claimHuaData).mockRejectedValue(new migrations.HuaDataInUseError(join(home, 'hua.db'), { program: 'desktop', pid: 42 }))
  const forward = vi.spyOn(bridge, 'forward').mockResolvedValue(0)
  const args = ['--workspace', alias, '--json', 'ping']
  await expect(prepareHuaRun(args, [])).resolves.toEqual({ exitCode: 0 })
  expect(forward).toHaveBeenCalledExactlyOnceWith(home, 42, workspace, args, expect.objectContaining({ task: 'ping' }))
  expect(process.cwd()).toBe(directory)
})

it.each([
  ['desktop', '无法连接正在使用数据的桌面版'], ['web', '浏览器界面正在使用'], ['cli', '另一个 dsh hua-run 任务'], [undefined, '另一个 hua 进程'],
] as const)('数据被 %s 占用时说明原因并以 3 退出', async (program, message) => {
  const holder = program && { program, pid: 1 }
  vi.mocked(migrations.claimHuaData).mockRejectedValue(new migrations.HuaDataInUseError(join(home, 'hua.db'), holder))
  await expect(prepareHuaRun(['--workspace', workspace, '画图'], [])).resolves.toEqual({ exitCode: EXIT_IN_USE })
  expect(stdout).toBe('')
  expect(stderr).toContain(message)
  expect(process.cwd()).toBe(directory)
})

it('已有数据需要升级、来自更新版本或无法打开时不启动', async () => {
  const run = () => prepareHuaRun(['--workspace', workspace, '画图'], [])
  const ready = vi.mocked(migrations.huaDatabaseReady)
  ready.mockReturnValueOnce(false)
  await expect(run()).resolves.toEqual({ exitCode: 1 })
  expect(stderr).toContain('请先打开一次桌面版')
  for (const [code, message] of [['HUA_DB_MODULE_TOO_NEW', '更新到同一版本'], ['HUA_DB_CORRUPT', '打开桌面版查看并恢复']] as const) {
    ready.mockImplementationOnce(() => { throw new migrations.HuaDbError('failed', code) })
    await expect(run()).resolves.toEqual({ exitCode: 1 })
    expect(stderr).toContain(message)
  }
})

it('无版本号的旧库在进入工作区前提示手动改名', async () => {
  writeFileSync(join(home, 'hua.db'), '')
  await expect(prepareHuaRun(['--workspace', workspace, '画图'], [])).resolves.toEqual({ exitCode: 1 })
  expect(stderr).toContain('改名保留')
  expect(stderr).toContain('重新填写模型连接和密钥')
  expect(stderr).toContain(home)
  expect(process.cwd()).toBe(directory)
})

it('桌面版设置损坏时停止，不改用默认设置', async () => {
  mkdirSync(join(home, 'profiles/hua'), { recursive: true })
  writeFileSync(join(home, 'profiles/hua/cordis.patch.yml'), 'autonomy: full_auto\n')
  await expect(prepareHuaRun(['--workspace', workspace, '画图'], [])).resolves.toEqual({ exitCode: 1 })
  expect(stderr).toContain('无法读取桌面版设置：内容不是插件列表')
})
