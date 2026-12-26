/** 提示词包的可移植内容。协议、数据库 ID、版本与激活状态不进入文件。 */
import { z } from 'zod'
import { PromptModuleInputSchema, PromptPackError } from './contract.ts'
import { promptChainKeys, type PromptChainKey, type PromptLocale, type PromptModuleDraft } from './types.ts'

export const packageInfo = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500),
})
const portable = PromptModuleInputSchema.extend({ name: z.string().trim().min(1).max(160) })
const modules = z.array(portable).max(50)
export const drafts = z.array(portable.extend({ key: z.string().min(1).optional() })).max(50)
  .refine(items => {
    const keys = items.flatMap(item => item.key ? [item.key] : [])
    return new Set(keys).size === keys.length
  })

export const packageFile = z.strictObject({
  version: z.literal('hua.prompt-package.v1'),
  package: packageInfo,
  chains: z.array(z.strictObject({
    chainKey: z.enum(promptChainKeys),
    locales: z.strictObject({ en: modules, 'zh-Hans': modules }),
  })).length(promptChainKeys.length).refine(chains => new Set(chains.map(c => c.chainKey)).size === chains.length),
})

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new PromptPackError('HUA_PROMPT_PACK_INVALID_INPUT', undefined, { cause: result.error })
  return result.data
}

export function decodePackage(data: string) {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch (cause) {
    throw new PromptPackError('HUA_PROMPT_PACK_INVALID_INPUT', undefined, { cause })
  }
  return parse(packageFile, value)
}

export function encodePackage(info: { name: string; description: string }, read: (chain: PromptChainKey, locale: PromptLocale) => readonly PromptModuleDraft[]): string {
  const items = (key: PromptChainKey, locale: PromptLocale) =>
    read(key, locale).map(({ name, content, isEnabled }) => ({ name, content, isEnabled }))
  return JSON.stringify({
    version: 'hua.prompt-package.v1',
    package: { name: info.name, description: info.description },
    chains: promptChainKeys.map(chainKey => ({
      chainKey, locales: { en: items(chainKey, 'en'), 'zh-Hans': items(chainKey, 'zh-Hans') },
    })),
  })
}
