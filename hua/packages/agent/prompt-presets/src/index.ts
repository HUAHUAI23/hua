/** 自由对话模板使用同一组本地服务方法和 Typert Remote 端点。 */
import { PROMPT_PRESET_MIGRATIONS } from './migrations.ts'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { SqliteRow, SqliteSession } from '@hua/db'
import { UUID_V7_PATTERN, uuidv7 } from '@hua/ids'
import { z } from 'zod'
import { builtins, preset, PromptPresetError, renderTemplate } from './templates.ts'
import type { PromptPreset, PromptPresetId, PromptPresetInput, PromptPresetPatch, PromptPresets } from './types.ts'

export type { PromptPreset, PromptPresetId, PromptPresetInput, PromptPresetPatch, PromptPresets } from './types.ts'
export { PromptPresetError } from './templates.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    promptPresets: PromptPresets
  }
}

export const name = 'hua-prompt-presets'
export const inject = ['huaDb']

const label = z.string().trim().min(1).refine(value => !value.includes('\0'))
const categorySchema = label.max(64)
const inputSchema = z.strictObject({
  name: label.max(128),
  category: categorySchema,
  template: z.string().refine(value => value.trim().length > 0 && !value.includes('\0')),
})
const patchSchema = inputSchema.partial().refine(patch => Object.values(patch).some(value => value !== undefined))
const rowSchema = inputSchema.extend({ id: z.string().refine(id => UUID_V7_PATTERN.test(id) || builtins.some(item => item.id === id)) })
const selectActive = 'SELECT id, name, category, template FROM prompt_presets WHERE deleted_at IS NULL'

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new PromptPresetError('INVALID', '请检查模板名称、分类和模板内容。')
  return result.data
}

function readRow(row: SqliteRow): PromptPreset {
  const result = rowSchema.safeParse(row)
  if (!result.success) throw new PromptPresetError('CORRUPT', '无法读取模板，请检查本地数据库。')
  const { id, ...input } = result.data
  return preset(brandString<PromptPresetId>(id), input)
}

function findBuiltin(id: PromptPresetId): PromptPreset | undefined {
  const item = builtins.find(entry => entry.id === id)
  if (!item && (typeof id !== 'string' || !UUID_V7_PATTERN.test(id))) {
    throw new PromptPresetError('INVALID', '请从列表选择有效的模板。')
  }
  return item
}

function readCurrent(tx: SqliteSession, id: PromptPresetId, expected?: PromptPresetInput): PromptPreset {
  const fallback = findBuiltin(id)
  const row = tx.get(selectActive + ' AND id = ?', [id])
  const current = row ? readRow(row) : fallback
  if (!current) throw new PromptPresetError('NOT_FOUND', '模板不存在或已删除，请刷新列表。')
  if (expected !== undefined) {
    const original = parse(inputSchema, expected)
    if (current.name !== original.name || current.category !== original.category || current.template !== original.template) {
      throw new PromptPresetError('CONFLICT', '模板已被修改，请另存副本或重新加载。')
    }
  }
  return current
}

function save(tx: SqliteSession, id: PromptPresetId, input: PromptPresetInput): PromptPreset {
  const item = preset(id, input)
  tx.writeSyncable('prompt_presets', { id, ...input })
  return item
}

/** 注册模板表和备份实体，卸载时释放两项注册。 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('prompt_presets', PROMPT_PRESET_MIGRATIONS))
  ctx.effect(() => ctx.huaDb.registerBackupTable({ table: 'prompt_presets', entityType: 'prompt_preset' }))
  new PromptPresetsController(ctx)
}

/** 内置目录与本机可备份模板的统一入口。 */
export class PromptPresetsController extends TypertRemoteService implements PromptPresets {
  constructor(ctx: Context) {
    super(ctx, 'promptPresets')
  }

  @Remote
  list(category?: string): readonly PromptPreset[] {
    const filter = parse(categorySchema.optional(), category)
    // 先应用个人版本，再按分类筛选，避免改分类后旧条目重新出现。
    const saved = this.ctx.huaDb.read(tx => tx.all(selectActive + ' ORDER BY created_at, id').map(readRow))
    const ids = new Set(saved.map(item => item.id))
    const items = [...builtins.filter(item => !ids.has(item.id)), ...saved]
    return filter === undefined ? items : items.filter(item => item.category === filter)
  }

  @Remote
  get(id: PromptPresetId): PromptPreset {
    return this.ctx.huaDb.read(tx => readCurrent(tx, id))
  }

  @Remote
  create(input: PromptPresetInput): PromptPreset {
    const data = parse(inputSchema, input)
    return this.ctx.huaDb.transaction(tx => save(tx, brandString<PromptPresetId>(uuidv7()), data))
  }

  @Remote
  update(id: PromptPresetId, patch: PromptPresetPatch, expected?: PromptPresetInput): PromptPreset {
    const changes = parse(patchSchema, patch)
    return this.ctx.huaDb.transaction(tx => {
      const current = readCurrent(tx, id, expected)
      return save(tx, id, {
        name: changes.name ?? current.name,
        category: changes.category ?? current.category,
        template: changes.template ?? current.template,
      })
    })
  }

  @Remote
  delete(id: PromptPresetId, expected?: PromptPresetInput): void {
    this.ctx.huaDb.transaction(tx => {
      if (readCurrent(tx, id, expected).builtin) throw new PromptPresetError('READ_ONLY', '内置模板不能删除。')
      tx.writeSyncable('prompt_presets', { id, deleted: true })
    })
  }

  @Remote
  render(id: PromptPresetId, values: Readonly<Record<string, string>>): string {
    const input: unknown = values
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new PromptPresetError('INVALID', '请按变量名填写文本。')
    }
    return renderTemplate(this.get(id), values)
  }
}
