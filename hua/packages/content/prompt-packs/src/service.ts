/** 本机提示词包。读取快照和所有条件写入均在一个事务内完成。 */
import type { HuaDb, SqliteSession } from '@hua/db'
import { previewPrompt } from './assembly.ts'
import { assemblePromptSnapshot, PromptPackError, PromptModuleInputSchema, type PromptPacks } from './contract.ts'
import { promptPackIndex } from './generated.ts'
import { decodePackage, drafts, encodePackage, packageInfo, parse } from './package-data.ts'
import {
  builtinId, checkRev, copy, editable, find, insert, migrateOverrides, packages, personal, readModules, replace,
  select, selection,
} from './store.ts'
import { promptLocales, type PromptChainKey, type PromptLocale, type PromptModuleInput, type PromptModuleVersion, type PromptProtocols } from './types.ts'

export type ProtocolReader = (chain: PromptChainKey, locale: PromptLocale) => PromptProtocols | undefined

function view(db: SqliteSession, id: string, chain: PromptChainKey, locale: PromptLocale) {
  return { pack: find(db, id), modules: readModules(db, id, chain, locale) }
}

export function createPromptPacksService(database: HuaDb, protocols?: ProtocolReader): PromptPacks {
  database.transaction(migrateOverrides)

  function capture(chain: PromptChainKey, locale: PromptLocale) {
    return database.transaction(db => view(db, selection(db).id, chain, locale))
  }

  // 首次覆盖复制并激活个人包，返回新选择版本供后续编辑。
  function edit(chain: PromptChainKey, locale: PromptLocale, key: string, expected: PromptModuleVersion, input?: PromptModuleInput) {
    return database.transaction(db => {
      let { id, rev: activeRev } = selection(db)
      if (id !== expected.packageId || activeRev !== expected.activeRev) {
        throw new PromptPackError('HUA_PROMPT_PACK_REV_CONFLICT')
      }
      const modules = readModules(db, id, chain, locale)
      const index = modules.findIndex(item => item.key === key)
      const current = modules[index]
      if (!current) throw new PromptPackError('HUA_PROMPT_PACK_MODULE_NOT_FOUND')
      checkRev(current.rev, expected.rev)
      if (!input && current.source === 'default') return { ...current, packageId: id, activeRev }
      const value = input ?? promptPackIndex[locale][chain].byKey[key]
      if (!value) throw new PromptPackError('HUA_PROMPT_PACK_MODULE_NOT_FOUND')
      if (id === builtinId) {
        id = copy(db, id, personal)
        select(db, id)
        activeRev = selection(db).rev
      }
      replace(db, id, chain, locale, modules.map(item => item.key === key ? { ...item, ...value } : item))
      const saved = readModules(db, id, chain, locale)[index]
      if (!saved) throw new PromptPackError('HUA_PROMPT_PACK_STORAGE_FAILED')
      return { ...saved, packageId: id, activeRev }
    })
  }

  return {
    catalog() {
      return database.transaction(db => {
        const { id, rev } = selection(db)
        return { activeRev: rev, packages: packages(db, id) }
      })
    },
    capture,
    readPackage(id, chain, locale) {
      return database.transaction(db => view(db, id, chain, locale))
    },
    createPackage(info) {
      const data = parse(packageInfo, info)
      return database.transaction(db => find(db, insert(db, data)))
    },
    copyPackage(id, name, expectedRev) {
      return database.transaction(db => {
        const source = find(db, id)
        checkRev(source.rev, expectedRev)
        const info = parse(packageInfo, { name, description: source.description })
        return find(db, copy(db, id, info))
      })
    },
    updatePackage(id, info, expectedRev) {
      editable(id)
      const draft = parse(packageInfo, info)
      return database.transaction(db => {
        const pack = find(db, id)
        if (pack.rev !== expectedRev) return { status: 'conflict', pack, draft }
        db.writeSyncable('prompt_packages', { id, ...draft })
        return { status: 'saved', pack: find(db, id) }
      })
    },
    deletePackage(id, expectedRev) {
      editable(id)
      database.transaction(db => {
        const pack = find(db, id)
        checkRev(pack.rev, expectedRev)
        if (pack.active) throw new PromptPackError('HUA_PROMPT_PACK_ACTIVE')
        for (const row of db.all('SELECT id FROM prompt_modules WHERE package_id=? AND deleted_at IS NULL', [id])) {
          if (typeof row.id !== 'string') throw new PromptPackError('HUA_PROMPT_PACK_STORAGE_FAILED')
          db.writeSyncable('prompt_modules', { id: row.id, deleted: true })
        }
        db.writeSyncable('prompt_packages', { id, deleted: true })
      })
    },
    activatePackage(id, expectedRev, activeRev) {
      return database.transaction(db => {
        const pack = find(db, id)
        checkRev(pack.rev, expectedRev)
        checkRev(selection(db).rev, activeRev)
        if (!pack.active) select(db, id)
        return { ...pack, active: true }
      })
    },
    exportPackage(id) {
      return database.transaction(db => encodePackage(find(db, id), (chain, locale) => readModules(db, id, chain, locale)))
    },
    importPackage(data) {
      const file = decodePackage(data)
      return database.transaction(db => {
        const id = insert(db, file.package)
        for (const { chainKey, locales } of file.chains) {
          for (const locale of promptLocales) {
            if (locales[locale].length) replace(db, id, chainKey, locale, locales[locale])
          }
        }
        return find(db, id)
      })
    },
    replaceModules(id, chain, locale, items, expectedRev) {
      editable(id)
      const draft = parse(drafts, items)
      return database.transaction(db => {
        const current = view(db, id, chain, locale)
        if (current.pack.rev !== expectedRev) return { status: 'conflict', view: current, draft }
        replace(db, id, chain, locale, draft)
        return { status: 'saved', view: view(db, id, chain, locale) }
      })
    },
    preview(id, chain, locale) {
      const { modules } = this.readPackage(id, chain, locale)
      const pair = protocols?.(chain, locale)
      if (!pair) throw new PromptPackError('HUA_PROMPT_PACK_PROTOCOL_UNAVAILABLE')
      return previewPrompt({ modules, locale, protocols: pair })
    },
    list(chain, locale) {
      return database.transaction(db => {
        const { id, rev } = selection(db)
        return readModules(db, id, chain, locale).map(item => ({ ...item, packageId: id, activeRev: rev }))
      })
    },
    save: (chain, locale, key, input, expected) => edit(chain, locale, key, expected, parse(PromptModuleInputSchema, input)),
    reset: (chain, locale, key, expected) => edit(chain, locale, key, expected),
    assemble: (chain, locale, pair) => assemblePromptSnapshot(locale, capture(chain, locale).modules, pair),
  }
}
