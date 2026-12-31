import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { prepareHuaWeb } from '../src/prepare.ts'

it('启动前拒绝未标版本的测试数据，说明手工处理办法并保留原库', async () => {
  const home = mkdtempSync(join(tmpdir(), 'hua-web-version-'))
  vi.stubEnv('HUA_HOME', home)
  onTestFinished(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })
  const path = join(home, 'hua.db')
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE hua_meta(key TEXT PRIMARY KEY, value TEXT)')
  db.close()
  const original = readFileSync(path)
  const message = await prepareHuaWeb()
  expect(message).toContain(home)
  expect(message).toContain('改名保留')
  expect(message).toContain('模型连接和密钥')
  expect(message).toContain('工作区文件夹')
  expect(readFileSync(path)).toEqual(original)
  expect(readdirSync(home)).not.toContain('hua.db.lock.json')
})
