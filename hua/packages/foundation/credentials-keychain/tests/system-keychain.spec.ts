/** Linux 无用户总线时无需 busctl，有总线时必须确认两类服务都不存在。 */
import { accessSync, constants, lstatSync, statSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSystemKeychain } from '../src/system-keychain.ts'

const missing = JSON.stringify({ type: 'as', data: [['org.freedesktop.DBus']] })
const present = JSON.stringify({ type: 'as', data: [['org.freedesktop.secrets']] })

vi.mock('node:fs', { spy: true })
beforeEach(() => {
  vi.mocked(accessSync).mockReturnValue(undefined)
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/session/bus')
  if (!process.getuid) vi.stubGlobal('process', { ...process, getuid: () => 1000 })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.mocked(lstatSync).mockReset()
  vi.mocked(accessSync).mockReset()
})

it('没有用户总线时不运行 busctl，路径不可访问时停止探测', async () => {
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', undefined)
  vi.stubEnv('XDG_RUNTIME_DIR', '/session')
  const run = vi.fn()
  const store = createSystemKeychain('linux', run)
  const probe = vi.mocked(lstatSync).mockReturnValue(undefined)
  expect(await store.available()).toBe(false)
  expect(probe.mock.calls.map(([path]) => path)).toEqual(['/session/bus', `/run/user/${process.getuid?.()}/bus`])
  probe.mockImplementationOnce(() => { throw new Error('denied') })
  await expect(store.available()).rejects.toThrow()
  expect(run).not.toHaveBeenCalled()
})

it.each(['地址', '运行目录', '系统目录'])('存在总线%s时查询失败不能改用文件', async entry => {
  vi.stubEnv('XDG_RUNTIME_DIR', '/session')
  if (entry !== '地址') vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', '')
  const probe = vi.mocked(lstatSync)
  if (entry === '系统目录') probe.mockReturnValueOnce(undefined)
  probe.mockReturnValueOnce(statSync('.'))
  const run = vi.fn().mockRejectedValue(new Error('timeout'))
  await expect(createSystemKeychain('linux', run).available()).rejects.toThrow('timeout')
  expect(run).toHaveBeenCalledOnce()
})

it.each([[present, missing, true], [missing, present, true], [missing, missing, false]] as const)(
  '检查可激活服务 %s 与当前服务 %s', async (activatable, running, result) => {
    const run = vi.fn<Parameters<typeof createSystemKeychain>[1]>().mockResolvedValueOnce(activatable).mockResolvedValueOnce(running)
    const store = createSystemKeychain('linux', run)
    expect(await store.available()).toBe(result)
    expect(run.mock.calls.map(([, args]) => args.at(-1))).toEqual(result && activatable === present
      ? ['ListActivatableNames'] : ['ListActivatableNames', 'ListNames'])
  },
)

it('探测异常或损坏的响应不能解释为系统没有钥匙串', async () => {
  const run = vi.fn<Parameters<typeof createSystemKeychain>[1]>().mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce('{"type":"as","data":[[null]]}')
  const store = createSystemKeychain('linux', run)
  await expect(store.available()).rejects.toThrow('denied')
  await expect(store.available()).rejects.toThrow('恢复')
})

it('已发现 Secret Service 后缺少 secret-tool 时停止读写', async () => {
  const run = vi.fn<Parameters<typeof createSystemKeychain>[1]>().mockResolvedValueOnce(present).mockRejectedValue(new Error('ENOENT'))
  const store = createSystemKeychain('linux', run)
  vi.mocked(accessSync).mockImplementationOnce(() => { throw new Error('ENOENT') })
  await expect(store.available()).rejects.toThrow('ENOENT')
  expect(accessSync).toHaveBeenCalledWith('/usr/bin/secret-tool', constants.X_OK)
  await expect(store.save('id', 'key')).rejects.toThrow('ENOENT')
  await expect(store.load('id')).rejects.toThrow('ENOENT')
  expect(run.mock.calls.map(([file]) => file)).toEqual(['/usr/bin/busctl', '/usr/bin/secret-tool', '/usr/bin/secret-tool'])
})

it.each(['linux', 'darwin'] as const)('%s 只通过标准输入保存主密钥', async platform => {
  const value = 'a'.repeat(64)
  const id = 'b'.repeat(64)
  const run = vi.fn<Parameters<typeof createSystemKeychain>[1]>().mockResolvedValueOnce('').mockResolvedValueOnce(platform === 'darwin' ? value + '\n' : value)
  const store = createSystemKeychain(platform, run)
  if (platform === 'darwin') expect(await store.available()).toBe(true)
  await store.save(id, value)
  if (platform === 'linux') expect(run.mock.calls[0]![1]).toContain('--label=hua Web')
  expect(await store.load(id)).toBe(value)
  expect(run.mock.calls[0]![2]).toContain(value)
  for (const [, args] of run.mock.calls) expect(JSON.stringify(args)).not.toContain(value)
})
