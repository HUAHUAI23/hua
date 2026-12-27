/** 随客户端发布的权益与目录验签公钥及目录同步配置。 */
import { importJWK, type CryptoKey } from 'jose'
import { z } from 'zod'
import { CATALOG_KINDS } from './catalog.ts'
import type { EntitlementKeys } from './token.ts'

/** 键为账号 API 的 origin，值为该环境的 Ed25519 公钥 JWK 字段。 */
const publicKeys = z.record(z.string().min(1), z.array(z.object({
  kid: z.string().min(1),
  x: z.string().regex(/^[\w-]{43}$/),
}))).default({})

const DEFAULT_CLIENT_VERSION = '0.2.3-alpha.4'
const MAX_TIMER_MS = 2_147_483_647

/**
 * `publicKeys` 验证权益令牌，取自 `db:entitlement-keys`；`catalogPublicKeys` 验证签名目录。
 * 两者不得共用密钥，否则目录密钥泄露后可以伪造权益。
 * `catalogApiBaseUrl` 为空时停用目录同步；`catalogArtifactOrigins` 为空时仅信任 API 同源制品。
 */
export const Config = z.strictObject({
  publicKeys,
  catalogPublicKeys: publicKeys,
  catalogApiBaseUrl: z.string().default(''),
  catalogArtifactOrigins: z.array(z.string().min(1)).default([]),
  catalogKinds: z.array(z.enum(CATALOG_KINDS)).min(1).default([...CATALOG_KINDS]),
  catalogClientVersion: z.string().min(1).default(DEFAULT_CLIENT_VERSION),
  catalogPollIntervalMs: z.number().int().min(1).max(MAX_TIMER_MS).optional(),
  catalogGraceMs: z.number().int().min(1).max(MAX_TIMER_MS).optional(),
  catalogCheckIntervalMs: z.number().int().min(1).max(MAX_TIMER_MS).optional(),
}).refine((config) => {
  const entitlement = new Set(Object.values(config.publicKeys).flat().map(key => key.x))
  return Object.values(config.catalogPublicKeys).flat().every(key => !entitlement.has(key.x))
}, 'Entitlement and catalog public keys must differ').prefault({})

/** Host profile 提供的设置。 */
export type Config = z.input<typeof Config>

/**
 * 导入权益公钥，返回按环境取键的查询。没有公钥的环境得到空表，其权益令牌一律验签失败。
 * @param config - profile 中的公钥配置。
 * @returns 按账号 API origin 查询公钥表。
 */
export function importEntitlementKeys(config: Config): Promise<(environment: string) => EntitlementKeys> {
  return importKeys(config, 'publicKeys')
}

/**
 * 导入目录公钥，供 `CatalogCache` 的 `keysFor` 使用。没有公钥的环境得到空表，其目录一律验签失败。
 * @param config - profile 中的公钥配置。
 * @returns 按账号 API origin 查询公钥表。
 */
export function importCatalogKeys(config: Config): Promise<(environment: string) => EntitlementKeys> {
  return importKeys(config, 'catalogPublicKeys')
}

async function importKeys(
  config: Config, field: 'publicKeys' | 'catalogPublicKeys',
): Promise<(environment: string) => EntitlementKeys> {
  const environments = new Map<string, EntitlementKeys>()
  for (const [environment, keys] of Object.entries(Config.parse(config)[field])) {
    const imported = new Map<string, CryptoKey>()
    for (const { kid, x } of keys) {
      if (imported.has(kid)) throw new RangeError(`Duplicate ${field} key id ${kid} for ${environment}`)
      // OKP 公钥总是导入为 CryptoKey，Uint8Array 只用于对称密钥。
      imported.set(kid, await importJWK({ kty: 'OKP', crv: 'Ed25519', x }, 'EdDSA') as CryptoKey)
    }
    environments.set(environment, imported)
  }
  const none: EntitlementKeys = new Map()
  return environment => environments.get(environment) ?? none
}
