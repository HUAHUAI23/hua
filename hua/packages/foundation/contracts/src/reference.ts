/** CHN 正文和 AST 清单共用的稳定引用语法。解析不代表资产存在或媒体已获授权。 */

import { z } from 'zod'

const prefixToKind = {
  img: 'image',
  voice: 'voice',
  upload: 'upload',
  char: 'character',
  scene: 'scene',
  prop: 'prop',
  var: 'variant',
} as const

const prefix = `(${Object.keys(prefixToKind).join('|')})`
const slug = '[a-z0-9]+(?:-[a-z0-9]+)*'

/** AST 与上传清单使用的裸键，例如 char_lin。 */
export const ReferenceKeySchema = z.string().regex(new RegExp(`^${prefix}_${slug}$`))
/** 正文中单个规范引用，包含 @。 */
export const ReferenceTokenSchema = z.string().regex(new RegExp(`^@${prefix}_${slug}$`))
/** 正文中引用的语义类型。 */
export type ReferenceKind = typeof prefixToKind[keyof typeof prefixToKind]
/** 含 @ 的规范引用。 */
export type ReferenceToken = z.infer<typeof ReferenceTokenSchema>
/** 原文的 UTF-16 半开区间覆盖完整写法，written 只记录与 token 不同的拼写。 */
export interface ExtractedReference {
  readonly token: ReferenceToken
  readonly refKey: string
  readonly kind: ReferenceKind
  readonly start: number
  readonly end: number
  readonly written?: string
}

// 仅容忍同一前缀重复一次。完整匹配 ASCII 键，避免把非法后缀前的部分绑定到另一项资产。
const inText = new RegExp(`(?<!@)@${prefix}_(?:\\1_)?(${slug})(?![\\w-])`, 'g')

/**
 * @param text - 含引用的原文。
 * @returns 按原文顺序保留每次出现的位置，供编译器分配槽位和替换引用。
 */
export function extractReferences(text: string): ExtractedReference[] {
  const references: ExtractedReference[] = []
  for (const match of text.matchAll(inText)) {
    const family = match[1] as keyof typeof prefixToKind
    const refKey = `${family}_${match[2]}`
    const token = `@${refKey}`
    const written = match[0]
    references.push({
      token, refKey, kind: prefixToKind[family], start: match.index, end: match.index + written.length,
      ...(written === token ? {} : { written }),
    })
  }
  return references
}
