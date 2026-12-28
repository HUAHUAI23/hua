/** 原生命令只接收非秘密标识，只有两个查询都成功才可确认 Linux 无服务。 */
import { expect, it, vi } from 'vitest'
import { createSystemKeychain } from '../src/system-keychain.ts'

const missing = JSON.stringify({ type: 'as', data: [['org.freedesktop.DBus']] })
const present = JSON.stringify({ type: 'as', data: [['org.freedesktop.secrets']] })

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

it.each(['linux', 'darwin'] as const)('%s 只通过标准输入保存主密钥', async platform => {
  const value = 'a'.repeat(64)
  const id = 'b'.repeat(64)
  const run = vi.fn<Parameters<typeof createSystemKeychain>[1]>().mockResolvedValueOnce('').mockResolvedValueOnce(platform === 'darwin' ? value + '\n' : value)
  const store = createSystemKeychain(platform, run)
  if (platform === 'darwin') expect(await store.available()).toBe(true)
  await store.save(id, value)
  expect(await store.load(id)).toBe(value)
  expect(run.mock.calls[0]![2]).toContain(value)
  for (const [, args] of run.mock.calls) expect(JSON.stringify(args)).not.toContain(value)
})
