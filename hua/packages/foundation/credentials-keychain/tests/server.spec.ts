/** 在隔离的用户目录中验证浏览器与命令行的同一份凭据。 */
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { credentialKey, credentialRef } from '@deepseek-ai/dsh-credentials'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as plugin from '../src/index.ts'
import { systemKeychain } from '../src/system-keychain.ts'

const ref = credentialRef('WEB_SECRET')
const secret = 'test secret which must never appear in files'
const recovery = { code: 'HUA_KEYCHAIN_RECOVERY_REQUIRED' }
const cliMissing = { code: 'HUA_KEYCHAIN_CLI_UNAVAILABLE' }

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function fixture(present = true) {
  const folder = await mkdtemp(join(tmpdir(), 'hua-web-credentials-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  vi.stubEnv('HOME', folder)
  const home = join(folder, 'data')
  const key = join(folder, '.config', 'hua-web', 'master.key')
  const path = join(home, 'credentials.enc')
  const marker = join(home, 'credentials.source')
  const keys = new Map<string, string>()
  const available = vi.spyOn(systemKeychain, 'available').mockResolvedValue(present)
  const save = vi.spyOn(systemKeychain, 'save').mockImplementation(async (id, value) => { keys.set(id, value) })
  const load = vi.spyOn(systemKeychain, 'load').mockImplementation(async id => keys.get(id) ?? '')
  async function mount(runtime: 'web' | 'cli') {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(plugin, { runtime, huaHome: home }).await()
    return ctx
  }
  const web = await mount('web')
  return { folder, home, key, path, marker, save, load, available, mount, store: web.huaCredentialStorage, web: web.credentials }
}

describe.skipIf(process.platform === 'win32')('macOS 与 Linux 的浏览器凭据', () => {
  it('钥匙串只创建一次，重启和非交互命令行都能解密并保留并发修改', async () => {
    const { store, web, key, save, mount, path, marker } = await fixture()
    expect(await store.status()).toBe('keychain')
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    expect(save).not.toHaveBeenCalled()
    const other = credentialRef('SECOND')
    const second = await mount('web')
    await Promise.all([web.set(ref, secret), second.credentials.set(other, 'other')])
    expect(save).toHaveBeenCalledTimes(1)
    const cli = await mount('cli')
    expect(cli.get('huaCredentialStorage')).toBeUndefined()
    expect(await cli.credentials.resolve(ref)).toEqual({ value: secret, source: 'hua-encrypted' })
    expect(await cli.credentials.resolve(other)).toMatchObject({ value: 'other' })
    await expect(cli.credentials.resolve(credentialRef('ABSENT'))).rejects.toMatchObject(cliMissing)
    await expect(stat(key)).rejects.toMatchObject({ code: 'ENOENT' })
    for (const file of [path, marker]) {
      expect((await stat(file)).mode & 0o777).toBe(0o600)
      const data = await readFile(file)
      expect(data.includes(secret)).toBe(false)
      expect(data.includes(save.mock.calls[0]![1])).toBe(false)
    }
  })

  it.each(['锁定', '拒绝', '丢失', '错钥'] as const)('已选钥匙串%s后不读写、不换源', async failure => {
    const { web, store, save, load, available, path, mount } = await fixture()
    await web.set(ref, secret)
    const before = await readFile(path)
    available.mockResolvedValue(false)
    if (failure === '丢失') load.mockResolvedValue('')
    else if (failure === '错钥') load.mockResolvedValue('1'.repeat(64))
    else load.mockRejectedValue(new Error(failure + secret))
    const { credentials, huaCredentialStorage } = await mount('web')
    expect(await huaCredentialStorage.status()).toBe('recovery')
    await expect(credentials.resolve(ref)).rejects.toMatchObject(recovery)
    await expect(web.set(ref, 'replacement')).rejects.toMatchObject(recovery)
    await expect(web.unset(ref)).rejects.toMatchObject(recovery)
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    expect(await readFile(path)).toEqual(before)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('探测失败不能授权文件，首次授权拒绝后只重试钥匙串', async () => {
    const { web, store, save, available } = await fixture()
    available.mockRejectedValue(new Error('bus failed'))
    expect(await store.status()).toBe('recovery')
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    available.mockResolvedValue(true)
    save.mockRejectedValueOnce(new Error(secret))
    await expect(web.set(ref, secret)).rejects.toMatchObject(recovery)
    available.mockResolvedValue(false)
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    available.mockResolvedValue(true)
    await web.set(ref, secret)
    expect(await store.status()).toBe('keychain')
  })

  it('无服务时需明确确认，确认前重新探测，命令行永远不初始化', async () => {
    const { store, web, available, mount, folder, home, save } = await fixture(false)
    expect(await store.status()).toBe('consent')
    await expect(web.set(ref, secret)).rejects.toMatchObject({ code: 'HUA_KEYCHAIN_SETUP_REQUIRED' })
    const { credentials } = await mount('cli')
    await expect(credentials.resolve(ref)).rejects.toMatchObject(cliMissing)
    await expect(credentials.set(ref, secret)).rejects.toMatchObject(cliMissing)
    available.mockResolvedValue(true)
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    await expect(credentials.set(ref, secret)).rejects.toMatchObject(cliMissing)
    expect(await readdir(home)).toEqual([])
    expect(await readdir(folder)).toEqual(['data'])
    expect(save).not.toHaveBeenCalled()
  })

  it('并发确认仅成功一次，文件模式重启后继续使用原主密钥', async () => {
    const { store, web, available, mount, key, path, save } = await fixture(false)
    const other = await mount('web')
    const results = await Promise.allSettled([store.enableFile(), other.huaCredentialStorage.enableFile()])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const master = await readFile(key)
    expect(master.length).toBe(32)
    expect((await stat(key)).mode & 0o777).toBe(0o600)
    expect((await stat(dirname(key))).mode & 0o777).toBe(0o700)
    available.mockResolvedValue(true)
    await web.set(ref, secret)
    const record = credentialKey('vendor', 'example')
    await web.modifyRecord(record, async () => ({ kind: 'api-key', key: secret }))
    const before = await readFile(path)
    await web.set(ref, secret)
    expect(await readFile(path)).not.toEqual(before)
    expect(before.includes(secret)).toBe(false)
    expect(before.includes(master)).toBe(false)
    const { credentials } = await mount('cli')
    expect(await credentials.readRecord(record)).toMatchObject({ key: secret })
    expect(await credentials.resolve(ref)).toMatchObject({ value: secret })
    expect(await store.status()).toBe('file')
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['文件权限', '目录权限', '主密钥丢失', '符号链接', '硬链接', '截断', '密文篡改', '来源丢失', '密文丢失'])(
    '%s后停止读写，不补建主密钥', async failure => {
      const { store, web, key, path, marker, mount, save } = await fixture(false)
      await store.enableFile()
      await web.set(ref, secret)
      switch (failure) {
        case '文件权限': await chmod(key, 0o640); break
        case '目录权限': await chmod(dirname(key), 0o755); break
        case '主密钥丢失': await unlink(key); break
        case '符号链接': {
          const backup = key + '.backup'
          await link(key, backup)
          await unlink(key)
          await symlink(backup, key)
          break
        }
        case '硬链接': await link(key, key + '.copy'); break
        case '截断': await writeFile(key, ''); break
        case '密文篡改': await writeFile(path, Buffer.alloc(64)); break
        case '来源丢失': await unlink(marker); break
        case '密文丢失': await unlink(path); break
      }
      const { credentials, huaCredentialStorage } = await mount('web')
      expect(await huaCredentialStorage.status()).toBe('recovery')
      await expect(credentials.resolve(ref)).rejects.toMatchObject(recovery)
      await expect(credentials.set(ref, 'new')).rejects.toMatchObject(recovery)
      await expect(huaCredentialStorage.enableFile()).rejects.toMatchObject(recovery)
      expect(save).not.toHaveBeenCalled()
    },
  )

  it('不覆盖重名主密钥，不将旧桌面密文当成新实例', async () => {
    const { store, web, key, home, path, save } = await fixture(false)
    await mkdir(dirname(key), { recursive: true, mode: 0o700 })
    await writeFile(key, 'existing')
    expect(await store.status()).toBe('recovery')
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    expect(await readFile(key, 'utf8')).toBe('existing')
    await unlink(key)
    await mkdir(home, { recursive: true })
    await writeFile(path, 'desktop')
    await expect(web.set(ref, secret)).rejects.toMatchObject(recovery)
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    expect(await readFile(path, 'utf8')).toBe('desktop')
    expect(save).not.toHaveBeenCalled()
  })
})
