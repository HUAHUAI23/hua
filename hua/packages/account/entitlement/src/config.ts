/** 随客户端发布的权益验签公钥。 */
import { importJWK, type CryptoKey } from 'jose'
import { z } from 'zod'
import type { EntitlementKeys } from './token.ts'

/**
 * 键为账号 API 的 origin，值为该环境的公钥。`kid` 与 `x` 取自
 * `db:entitlement-keys` 列出的 Ed25519 公钥 JWK。
 */
export const Config = z.strictObject({
  publicKeys: z.record(z.string().min(1), z.array(z.object({
    kid: z.string().min(1),
    x: z.string().regex(/^[\w-]{43}$/),
  }))).default({}),
}).prefault({})

/** Host profile 提供的设置。 */
export type Config = z.input<typeof Config>

/**
 * 导入全部公钥，返回按环境取键的查询。没有公钥的环境得到空表，其权益令牌一律验签失败。
 * @param config - profile 中的公钥配置。
 * @returns 按账号 API origin 查询公钥表。
 */
export async function importEntitlementKeys(config: Config): Promise<(environment: string) => EntitlementKeys> {
  const environments = new Map<string, EntitlementKeys>()
  for (const [environment, keys] of Object.entries(Config.parse(config).publicKeys)) {
    const imported = new Map<string, CryptoKey>()
    for (const { kid, x } of keys) {
      if (imported.has(kid)) throw new RangeError(`Duplicate entitlement key id ${kid} for ${environment}`)
      // OKP 公钥总是导入为 CryptoKey，Uint8Array 只用于对称密钥。
      imported.set(kid, await importJWK({ kty: 'OKP', crv: 'Ed25519', x }, 'EdDSA') as CryptoKey)
    }
    environments.set(environment, imported)
  }
  const none: EntitlementKeys = new Map()
  return environment => environments.get(environment) ?? none
}
