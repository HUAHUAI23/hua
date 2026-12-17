/** SQLite-backed prompt module overrides and deterministic three-layer assembly. */
import { createHash } from 'node:crypto'
import type { HuaDb, SqliteRow } from '@hua/db'
import { isUuidV7, uuidv7 } from '@hua/ids'
import { assemblePromptSnapshot, parsePromptModuleInput, PromptPackError, PromptModuleInputSchema, type PromptPacks } from './contract.ts'
import { promptPackIndex } from './generated.ts'
import { promptChainKeys, promptLocales, type PromptChainKey, type PromptLocale, type PromptModuleInput, type PromptModuleState, type PromptProtocols } from './types.ts'

function isChain(value: string): value is PromptChainKey {
  return (promptChainKeys as readonly string[]).includes(value)
}

function isLocale(value: string): value is PromptLocale {
  return (promptLocales as readonly string[]).includes(value)
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new PromptPackError('HUA_PROMPT_PACK_STORAGE_FAILED')
  return value
}

function contentDigest(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new PromptPackError('HUA_PROMPT_PACK_STORAGE_FAILED')
  return value
}

function rowId(row: SqliteRow): string {
  const id = text(row.id)
  if (!isUuidV7(id)) throw new PromptPackError('HUA_PROMPT_PACK_STORAGE_FAILED')
  return id
}

function rowInput(row: SqliteRow): PromptModuleInput {
  const content = text(row.content)
  const enabled = row.enabled
  if (enabled !== 0 && enabled !== 1) throw new PromptPackError('HUA_PROMPT_PACK_STORAGE_FAILED')
  try {
    return parsePromptModuleInput({ content, isEnabled: enabled === 1 })
  } catch (error) {
    throw new PromptPackError('HUA_PROMPT_PACK_STORAGE_FAILED', undefined, { cause: error })
  }
}

function validateChain(chain: string): asserts chain is PromptChainKey {
  if (!isChain(chain)) throw new PromptPackError('HUA_PROMPT_PACK_INVALID_INPUT')
}

function validateLocale(locale: string): asserts locale is PromptLocale {
  if (!isLocale(locale)) throw new PromptPackError('HUA_PROMPT_PACK_INVALID_INPUT')
}

function validateExpectedRev(expectedRev: number | null): void {
  if (expectedRev !== null && (!Number.isSafeInteger(expectedRev) || expectedRev < 1)) {
    throw new PromptPackError('HUA_PROMPT_PACK_INVALID_INPUT')
  }
}

function builtIn(chain: PromptChainKey, locale: PromptLocale, moduleKey: string) {
  const module = promptPackIndex[locale][chain].byKey[moduleKey]
  if (!module || !Object.hasOwn(promptPackIndex[locale][chain].byKey, moduleKey)) {
    throw new PromptPackError('HUA_PROMPT_PACK_MODULE_NOT_FOUND')
  }
  return module
}

function stateFromBuiltIn(chain: PromptChainKey, locale: PromptLocale, moduleKey: string, row?: SqliteRow): PromptModuleState {
  const module = builtIn(chain, locale, moduleKey)
  if (!row || row.deleted_at !== null) {
    return { ...module, source: 'default', rev: row ? integer(row.rev) : null }
  }
  const input = rowInput(row)
  return { ...module, ...input, digest: contentDigest(input.content), source: 'override', rev: integer(row.rev) }
}

function findRow(database: HuaDb, chain: PromptChainKey, locale: PromptLocale, moduleKey: string): SqliteRow | undefined {
  return database.read(session => session.get(
    'SELECT * FROM prompt_modules WHERE chain_key=? AND locale=? AND module_key=?',
    [chain, locale, moduleKey],
  ))
}

/** Create a prompt module service over the registered SQLite table. */
export function createPromptPacksService(database: HuaDb): PromptPacks {
  function list(chain: PromptChainKey, locale: PromptLocale): readonly PromptModuleState[] {
    validateChain(chain)
    validateLocale(locale)
    const rows = database.read(session => session.all(
      'SELECT * FROM prompt_modules WHERE chain_key=? AND locale=?',
      [chain, locale],
    ))
    const byKey = new Map(rows.map(row => [text(row.module_key), row]))
    return promptPackIndex[locale][chain].order.map(moduleKey => stateFromBuiltIn(chain, locale, moduleKey, byKey.get(moduleKey)))
  }

  function save(
    chain: PromptChainKey,
    locale: PromptLocale,
    moduleKey: string,
    input: PromptModuleInput,
    expectedRev: number | null,
  ): PromptModuleState {
    validateChain(chain)
    validateLocale(locale)
    builtIn(chain, locale, moduleKey)
    validateExpectedRev(expectedRev)
    const parsed = PromptModuleInputSchema.safeParse(input)
    if (!parsed.success) throw new PromptPackError('HUA_PROMPT_PACK_INVALID_INPUT', undefined, { cause: parsed.error })
    const row = database.transaction(session => {
      const current = session.get(
        'SELECT * FROM prompt_modules WHERE chain_key=? AND locale=? AND module_key=?',
        [chain, locale, moduleKey],
      )
      const currentRev = current ? integer(current.rev) : null
      if (expectedRev !== currentRev) throw new PromptPackError('HUA_PROMPT_PACK_REV_CONFLICT', currentRev)
      const id = current ? rowId(current) : uuidv7()
      session.writeSyncable('prompt_modules', {
        id,
        chain_key: chain,
        locale,
        module_key: moduleKey,
        content: parsed.data.content,
        enabled: parsed.data.isEnabled ? 1 : 0,
      })
      const saved = session.get('SELECT * FROM prompt_modules WHERE id=?', [id])
      if (!saved) throw new PromptPackError('HUA_PROMPT_PACK_STORAGE_FAILED')
      return saved
    })
    return stateFromBuiltIn(chain, locale, moduleKey, row)
  }

  function reset(chain: PromptChainKey, locale: PromptLocale, moduleKey: string, expectedRev: number | null): PromptModuleState {
    validateChain(chain)
    validateLocale(locale)
    builtIn(chain, locale, moduleKey)
    validateExpectedRev(expectedRev)
    const current = findRow(database, chain, locale, moduleKey)
    const currentRev = current ? integer(current.rev) : null
    if (expectedRev !== currentRev) throw new PromptPackError('HUA_PROMPT_PACK_REV_CONFLICT', currentRev)
    if (!current || current.deleted_at !== null) return stateFromBuiltIn(chain, locale, moduleKey, current)
    const resetRow = database.transaction(session => {
      session.writeSyncable('prompt_modules', { id: rowId(current), deleted: true })
      const deleted = session.get('SELECT * FROM prompt_modules WHERE id=?', [rowId(current)])
      if (!deleted) throw new PromptPackError('HUA_PROMPT_PACK_STORAGE_FAILED')
      return deleted
    })
    return stateFromBuiltIn(chain, locale, moduleKey, resetRow)
  }

  function assemble(chain: PromptChainKey, locale: PromptLocale, protocols: PromptProtocols): string {
    return assemblePromptSnapshot(locale, list(chain, locale), protocols)
  }

  return { list, save, reset, assemble }
}
