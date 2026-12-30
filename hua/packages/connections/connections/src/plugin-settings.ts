/** 生成连接与素材备案共用的表单声明。普通字段和凭据分开存储。 */
import { z } from 'zod'

const text = z.string().trim().min(1).max(256)
const label = z.strictObject({ zh: text, en: text })
const field = { key: text.regex(/^[a-zA-Z][a-zA-Z0-9_]*$/).refine(key => !Object.hasOwn(Object.prototype, key)), label }
const setting = z.discriminatedUnion('type', [
  z.strictObject({ ...field, type: z.literal('text'), default: text.optional(), hint: label.optional() }),
  z.strictObject({ ...field, type: z.literal('secret') }),
  z.strictObject({ ...field, type: z.literal('select'), default: text.optional(),
    createBucket: text.optional(), hint: label.optional(),
    options: z.array(z.strictObject({ value: text, label })).min(1) }),
])

/** 字段名、选项值必须唯一，选择项的默认值须在选项中。 */
export const PluginSettingsSchema = z.array(setting).refine(items => {
  if (new Set(items.map(item => item.key)).size !== items.length) return false
  return items.every(item => {
    if (item.type !== 'select') return true
    const values = new Set(item.options.map(option => option.value))
    if (item.createBucket && (!item.default || item.createBucket === item.default || !values.has(item.createBucket))) return false
    return values.size === item.options.length && (!item.default || values.has(item.default))
  })
})

export type PluginSetting = z.output<typeof setting>

/**
 * @param fields 插件声明的字段。
 * @param input 已保存或刚提交的值。
 * @returns 按字段类别拆分的值。缺项、多余字段或非法选项返回 undefined，错误不包含输入。
 */
export function pluginSettings(fields: readonly PluginSetting[], input: Readonly<Record<string, string>>) {
  const parsed = z.record(z.string(), z.string().trim().min(1).max(4096)).safeParse(input)
  if (!parsed.success || Object.keys(input).some(key => !fields.some(item => item.key === key))) return
  const settings: Record<string, string> = {}
  const secrets: Record<string, string> = {}
  for (const item of fields) {
    const value = parsed.data[item.key] ?? (item.type === 'secret' ? undefined : item.default)
    if (!value || (item.type === 'select' && !item.options.some(option => option.value === value))) return
    if (item.type === 'secret') secrets[item.key] = value
    else settings[item.key] = value
  }
  return { settings, secrets }
}
