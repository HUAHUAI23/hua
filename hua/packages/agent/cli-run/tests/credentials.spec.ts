import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { credentialKey, credentialRef } from '@deepseek-ai/dsh-credentials'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as plugin from '../src/credentials.ts'

let home: string
let ctx: Context
const key = credentialRef('SAVED_KEY')
const record = credentialKey('mcp', 'server')
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'hua-run-credentials-'))
  vi.stubEnv('HUA_HOME', home)
  ctx = new Context()
  await ctx.plugin(plugin)
})
afterEach(async () => {
  await ctx.fiber.dispose()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

it('桌面版从未保存密钥时视为没有配置', async () => {
  await expect(ctx.credentials.resolve(key)).resolves.toBeUndefined()
  await expect(ctx.credentials.describe(key)).resolves.toEqual({ configured: false, writable: false })
})

it('桌面版保存过密钥时说明原因，不读取也不改写密文', async () => {
  const file = join(home, 'credentials.enc')
  writeFileSync(file, 'sealed')
  await expect(ctx.credentials.resolve(key)).rejects.toMatchObject({ code: 'HUA_RUN_CREDENTIALS_UNAVAILABLE' })
  await expect(ctx.credentials.set(key, 'value')).rejects.toThrow('需要在桌面版中使用')
  await expect(ctx.credentials.readRecord(record)).rejects.toMatchObject({ code: 'HUA_RUN_CREDENTIALS_UNAVAILABLE' })
  await expect(ctx.credentials.unset(key)).rejects.toMatchObject({ code: 'HUA_RUN_CREDENTIALS_UNAVAILABLE' })
  expect(readFileSync(file, 'utf8')).toBe('sealed')
})
