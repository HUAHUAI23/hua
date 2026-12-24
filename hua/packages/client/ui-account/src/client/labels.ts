/** 账号页组件共用的翻译函数类型与档位名称。 */
import type { AccountLocaleKey } from './locales.ts'

/** Translate one key of the account dictionary. */
export type AccountTranslate = (key: AccountLocaleKey, params?: Record<string, string>) => string

const TIER_KEYS = new Map<string, AccountLocaleKey>([
  ['free', 'tierFree'], ['pro', 'tierPro'], ['studio', 'tierStudio'],
])

/**
 * 档位名称只用于展示；未收录的档位显示服务端原值。
 * @param tier - 服务端档位键。
 * @param t - 账号页翻译函数。
 * @returns 展示名称。
 */
export function tierName(tier: string, t: AccountTranslate): string {
  const key = TIER_KEYS.get(tier)
  return key ? t(key) : tier
}
