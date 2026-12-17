/** 自由对话预设使用同一组本地服务方法和 Typert Remote 端点。 */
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
const rowSchema = inputSchema.extend({ id: z.string().regex(UUID_V7_PATTERN) })
const selectActive = 'SELECT id, name, category, template FROM prompt_presets WHERE deleted_at IS NULL'

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new PromptPresetError('INVALID', '请检查预设名称、分类和模板内容。')
  return result.data
}

function readRow(row: SqliteRow): PromptPreset {
  const result = rowSchema.safeParse(row)
  if (!result.success) throw new PromptPresetError('CORRUPT', '无法读取预设，请检查本地数据库。')
  const { id, ...input } = result.data
  return preset(brandString<PromptPresetId>(id), input)
}

function findBuiltin(id: PromptPresetId): PromptPreset | undefined {
  const item = builtins.find(entry => entry.id === id)
  if (!item && (typeof id !== 'string' || !UUID_V7_PATTERN.test(id))) {
    throw new PromptPresetError('INVALID', '请从列表选择有效的预设。')
  }
  return item
}

function readUser(tx: SqliteSession, id: PromptPresetId): PromptPreset {
  const row = tx.get(selectActive + ' AND id = ?', [id])
  if (!row) throw new PromptPresetError('NOT_FOUND', '预设不存在或已删除，请刷新列表。')
  return readRow(row)
}

function save(tx: SqliteSession, id: PromptPresetId, input: PromptPresetInput): PromptPreset {
  const item = preset(id, input)
  tx.writeSyncable('prompt_presets', { id, ...input })
  return item
}

/** 注册预设表和备份实体，卸载时释放两项注册。 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('prompt_presets', [{
    version: 1,
    up: tx => {
      tx.exec(`
        CREATE TABLE prompt_presets (
          id TEXT PRIMARY KEY NOT NULL,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          template TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          deleted_at INTEGER,
          rev INTEGER NOT NULL,
          origin_device_id TEXT NOT NULL
        ) STRICT
      `)
    },
  }]))
  ctx.effect(() => ctx.huaDb.registerBackupTable({ table: 'prompt_presets', entityType: 'prompt_preset' }))
  new PromptPresetsController(ctx)
}

/** 内置目录与本机可备份预设的统一入口。 */
export class PromptPresetsController extends TypertRemoteService implements PromptPresets {
  constructor(ctx: Context) {
    super(ctx, 'promptPresets')
  }

  @Remote
  list(category?: string): readonly PromptPreset[] {
    const filter = parse(categorySchema.optional(), category)
    const items = builtins.filter(item => filter === undefined || item.category === filter)
    const where = filter === undefined ? '' : ' AND category = ?'
    const rows = this.ctx.huaDb.read(tx => tx.all(selectActive + where + ' ORDER BY created_at, id', filter === undefined ? [] : [filter]))
    return [...items, ...rows.map(readRow)]
  }

  @Remote
  get(id: PromptPresetId): PromptPreset {
    return findBuiltin(id) ?? this.ctx.huaDb.read(tx => readUser(tx, id))
  }

  @Remote
  create(input: PromptPresetInput): PromptPreset {
    const data = parse(inputSchema, input)
    return this.ctx.huaDb.transaction(tx => save(tx, brandString<PromptPresetId>(uuidv7()), data))
  }

  @Remote
  update(id: PromptPresetId, patch: PromptPresetPatch): PromptPreset {
    if (findBuiltin(id)) throw new PromptPresetError('READ_ONLY', '内置预设只读，请另存为用户预设。')
    const changes = parse(patchSchema, patch)
    return this.ctx.huaDb.transaction(tx => {
      const current = readUser(tx, id)
      return save(tx, id, {
        name: changes.name ?? current.name,
        category: changes.category ?? current.category,
        template: changes.template ?? current.template,
      })
    })
  }

  @Remote
  delete(id: PromptPresetId): void {
    if (findBuiltin(id)) throw new PromptPresetError('READ_ONLY', '内置预设不能删除。')
    this.ctx.huaDb.transaction(tx => {
      readUser(tx, id)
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
