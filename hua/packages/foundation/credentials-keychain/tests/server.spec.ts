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
  function desktop(storage: plugin.SafeStorage) {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    return new plugin.KeychainCredentialProvider(ctx, { huaHome: home }, storage)
  }
  return { folder, home, key, path, marker, save, load, available, mount, desktop, store: web.huaCredentialStorage, web: web.credentials }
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
    expect(await store.status()).toBe('unavailable')
    await expect(store.reset()).rejects.toMatchObject(recovery)
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    available.mockResolvedValue(true)
    save.mockRejectedValueOnce(new Error(secret))
    await expect(web.set(ref, secret)).rejects.toMatchObject(recovery)
    available.mockResolvedValue(false)
    expect(await store.status()).toBe('unavailable')
    await expect(store.reset()).rejects.toMatchObject(recovery)
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    available.mockResolvedValue(true)
    expect(await store.status()).toBe('keychain')
    await web.set(ref, secret)
    expect(await store.status()).toBe('keychain')
  })

  it.each(['v1:keychain:pending', 'invalid'])('有密文时不能凭 %s 重新初始化', async source => {
    const { store, marker, path, web, save } = await fixture()
    await web.set(ref, secret)
    const before = await readFile(path)
    await writeFile(marker, source)
    expect(await store.status()).toBe('unavailable')
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    await expect(web.set(ref, 'replacement')).rejects.toMatchObject(recovery)
    expect(await readFile(path)).toEqual(before)
    expect(save).toHaveBeenCalledOnce()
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
    expect(await store.status()).toBe('file')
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

  it('不覆盖或移走无法确认归属的重名主密钥', async () => {
    const { store, key } = await fixture(false)
    await mkdir(dirname(key), { recursive: true, mode: 0o700 })
    await writeFile(key, 'existing')
    expect(await store.status()).toBe('unavailable')
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    await expect(store.reset()).rejects.toMatchObject(recovery)
    expect(await readFile(key, 'utf8')).toBe('existing')
  })

  it('浏览器与命令行遇到桌面密文时停止读写，不能通过确认或重设移走密文', async () => {
    const { store, web, desktop: createDesktop, mount, path, marker, save } = await fixture(false)
    const storage = {
      encryptString: async (text: string) => Buffer.from('desktop:' + text),
      decryptString: async (bytes: Buffer) => bytes.toString().slice('desktop:'.length),
    }
    const desktop = createDesktop(storage)
    await desktop.set(ref, 'desktop')
    const before = await readFile(path)
    const info = await stat(path)
    const { credentials } = await mount('cli')
    expect(await store.status()).toBe('desktop')
    for (const provider of [web, credentials]) {
      await expect(provider.resolve(ref)).rejects.toMatchObject({ code: 'HUA_KEYCHAIN_DESKTOP_DIRECTORY' })
      await expect(provider.set(ref, secret)).rejects.toThrow('由桌面版保存，请在本版本使用单独的数据目录')
    }
    await expect(store.reset()).rejects.toMatchObject(recovery)
    await expect(store.enableFile()).rejects.toMatchObject(recovery)
    expect(await readFile(path)).toEqual(before)
    expect((await stat(path)).mtimeMs).toBe(info.mtimeMs)
    expect(await desktop.resolve(ref)).toMatchObject({ value: 'desktop' })
    await writeFile(marker, '')
    await expect(store.reset()).rejects.toMatchObject(recovery)
    expect(await readFile(path)).toEqual(before)
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['完整', '来源丢失', '密文丢失'])('桌面版遇到浏览器凭据（%s）时不调用 IPC、不改写文件', async state => {
    const { store, web, desktop: createDesktop, home, path, marker } = await fixture(false)
    await store.enableFile()
    await web.set(ref, secret)
    if (state === '来源丢失') await unlink(marker)
    if (state === '密文丢失') await unlink(path)
    const files = async () => Promise.all((await readdir(home)).map(async name => {
      const file = join(home, name)
      return [name, (await stat(file)).mtimeMs, await readFile(file)]
    }))
    const before = await files()
    const storage = { encryptString: vi.fn(), decryptString: vi.fn() }
    const desktop = createDesktop(storage)
    await expect(desktop.resolve(ref)).rejects.toMatchObject({ code: 'HUA_KEYCHAIN_WEB_DIRECTORY' })
    await expect(desktop.set(ref, 'new')).rejects.toThrow('由浏览器版保存，请在本版本使用单独的数据目录')
    expect(storage.encryptString).not.toHaveBeenCalled()
    expect(storage.decryptString).not.toHaveBeenCalled()
    expect(await files()).toEqual(before)
  })

  it('旧版浏览器密文仍通过原始来源认证，下一次保存时补上文件头', async () => {
    const { store, web, path } = await fixture(false)
    await store.enableFile()
    await web.set(ref, secret)
    const header = Buffer.from('HUA-WEB-1\n')
    const bytes = await readFile(path)
    expect(bytes.subarray(0, header.length)).toEqual(header)
    await writeFile(path, bytes.subarray(header.length))
    expect(await web.resolve(ref)).toMatchObject({ value: secret })
    await web.set(ref, 'new')
    expect((await readFile(path)).subarray(0, header.length)).toEqual(header)
  })

  it.each(['钥匙串', '文件', '权限异常'])('%s无法恢复时只留存旧凭据，一次确认后必须重新初始化', async kind => {
    const { home, path, marker, key, load, web, store, mount, available } = await fixture(kind === '钥匙串')
    if (kind !== '钥匙串') await store.enableFile()
    await web.set(ref, secret)
    const ciphertext = await readFile(path)
    const source = await readFile(marker)
    const original = kind === '权限异常' ? await readFile(key) : undefined
    await expect(store.reset()).rejects.toMatchObject(recovery)
    const data = join(home, 'hua.db')
    await writeFile(data, '画布、会话和素材')
    available.mockResolvedValue(false)
    if (kind === '钥匙串') load.mockResolvedValue('')
    if (kind === '文件') await unlink(key)
    if (kind === '权限异常') await chmod(key, 0o640)
    const other = await mount('web')
    const results = await Promise.allSettled([store.reset(), other.huaCredentialStorage.reset()])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const backups = (await readdir(home)).filter(name => name.startsWith('credentials-backup-'))
    expect(backups).toHaveLength(1)
    const backup = join(home, backups[0]!)
    expect((await stat(backup)).mode & 0o777).toBe(0o700)
    if (original) {
      const [folder] = await readdir(dirname(key))
      expect(folder).toMatch(/^backup-/u)
      expect(await readFile(join(dirname(key), folder!, 'master.key'))).toEqual(original)
    }
    expect(await readFile(join(backup, 'credentials.enc'))).toEqual(ciphertext)
    expect(await readFile(join(backup, 'credentials.source'))).toEqual(source)
    expect(await readFile(data, 'utf8')).toBe('画布、会话和素材')
    const restarted = await mount('web')
    expect(await restarted.huaCredentialStorage.status()).toBe('consent')
    expect(await restarted.credentials.resolve(ref)).toBeUndefined()
    await expect(restarted.credentials.set(ref, 'new')).rejects.toMatchObject({ code: 'HUA_KEYCHAIN_SETUP_REQUIRED' })
    await restarted.huaCredentialStorage.enableFile()
    await restarted.credentials.set(ref, 'new')
    await expect(store.reset()).rejects.toMatchObject(recovery)
    expect(await web.resolve(ref)).toMatchObject({ value: 'new' })
  })

  it('同名文件指纹不符时重设不得改动，恢复原文件后旧页面也不能重设', async () => {
    const { store, web, key, path } = await fixture(false)
    await store.enableFile()
    await web.set(ref, secret)
    const original = await readFile(key)
    const before = await readFile(path)
    await writeFile(key, Buffer.alloc(32))
    await expect(store.reset()).rejects.toMatchObject(recovery)
    expect(await readFile(key)).toEqual(Buffer.alloc(32))
    expect(await readFile(path)).toEqual(before)
    await writeFile(key, original)
    await expect(store.reset()).rejects.toMatchObject(recovery)
    expect(await web.resolve(ref)).toMatchObject({ value: secret })
  })

  it('重设在移走密文后中断时，重启仍需确认，不能直接写入或换源', async () => {
    const { store, web, key, path, mount } = await fixture(false)
    await store.enableFile()
    await web.set(ref, secret)
    await unlink(key)
    await unlink(path)
    const restarted = await mount('web')
    await expect(restarted.credentials.set(ref, 'new')).rejects.toMatchObject(recovery)
    await expect(restarted.huaCredentialStorage.enableFile()).rejects.toMatchObject(recovery)
    await restarted.huaCredentialStorage.reset()
    expect(await store.status()).toBe('consent')
  })
})
