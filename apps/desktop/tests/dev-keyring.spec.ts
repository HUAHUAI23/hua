import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = resolve('hua', 'scripts', 'with-dev-keyring.sh')
const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform !== 'linux')('with-dev-keyring.sh', () => {
  it('refuses NODE_ENV=production and production ~/.hua HUA_HOME', () => {
    const prodEnv = spawnSync('bash', [SCRIPT, 'true'], {
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production', HUA_HOME: '/tmp/hua-dev-check' },
    })
    expect(prodEnv.status).toBe(1)
    expect(prodEnv.stderr).toContain('NODE_ENV=production')

    const prodHome = spawnSync('bash', [SCRIPT, 'true'], {
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development', HUA_HOME: join(process.env.HOME ?? '/root', '.hua') },
    })
    expect(prodHome.status).toBe(1)
    expect(prodHome.stderr).toContain('生产目录')
  })

  it('refuses symlink and parent-traversal paths resolving into production ~/.hua', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'hua-dev-keyring-guard-'))
    tempDirs.push(sandbox)

    const fakeHome = join(sandbox, 'home')
    const prodDir = join(fakeHome, '.hua')
    const siblingDir = join(fakeHome, 'workspace')
    mkdirSync(prodDir, { recursive: true })
    mkdirSync(siblingDir, { recursive: true })

    const symlinkToProd = join(sandbox, 'hua-home-link')
    symlinkSync(prodDir, symlinkToProd)

    const symlinkToHome = join(sandbox, 'home-link')
    symlinkSync(fakeHome, symlinkToHome)

    const storeLinkDir = join(sandbox, 'dev-home-with-store-link')
    mkdirSync(storeLinkDir, { recursive: true })
    symlinkSync(join(prodDir, 'dev-keyring.json'), join(storeLinkDir, 'dev-keyring.json'))

    const rejectedPaths = [
      symlinkToProd,
      join(symlinkToProd, 'nested'),
      join(symlinkToHome, '.hua'),
      join(siblingDir, '..', '.hua'),
      join(siblingDir, '..', '.hua', 'nested'),
      storeLinkDir,
    ]

    for (const candidate of rejectedPaths) {
      const result = spawnSync('bash', [SCRIPT, 'true'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: fakeHome, NODE_ENV: 'development', HUA_HOME: candidate },
      })
      expect(result.status, `expected rejection for ${candidate}`).toBe(1)
      expect(result.stderr, `expected guard message for ${candidate}`).toContain('生产目录')
    }

    expect(existsSync(join(prodDir, 'dev-keyring.json'))).toBe(false)
  })

  it('starts an isolated D-Bus KWallet5 test keyring and persists its dev store at mode 0600', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hua-dev-keyring-test-'))
    tempDirs.push(dir)
    const probe = `
import dbus
bus = dbus.SessionBus()
obj = bus.get_object('org.kde.kwalletd5', '/modules/kwalletd5')
iface = dbus.Interface(obj, 'org.kde.KWallet')
assert iface.isEnabled() is True or bool(iface.isEnabled())
wallet = str(iface.networkWallet())
handle = int(iface.open(wallet, dbus.Int64(0), 'hua-test'))
assert iface.createFolder(handle, 'Chrome Keys', 'hua-test')
assert int(iface.entryType(handle, 'Chrome Keys', 'Chrome Safe Storage', 'hua-test')) == 0
assert int(iface.writePassword(handle, 'Chrome Keys', 'Chrome Safe Storage', 'secret-key-1', 'hua-test')) == 0
assert int(iface.entryType(handle, 'Chrome Keys', 'Chrome Safe Storage', 'hua-test')) == 1
assert str(iface.readPassword(handle, 'Chrome Keys', 'Chrome Safe Storage', 'hua-test')) == 'secret-key-1'
print('KEYRING_OK')
`
    const result = spawnSync('bash', [SCRIPT, 'python3', '-c', probe], {
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development', HUA_HOME: dir },
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('KEYRING_OK')
    const storeMode = statSync(join(dir, 'dev-keyring.json')).mode & 0o777
    expect(storeMode).toBe(0o600)
  })
})
