/** 同一临时库内用设置页的导入和预览服务生成两组输入。 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  assetsExtractProtocols, reviewProtocols, screenplayProtocols, shotsCompileProtocols, storyboardProtocols,
  styleProtocols, watchProtocols,
} from '@hua/chains'
import { openTestDatabase } from '@hua/db'
import { createPromptPacksService, PROMPT_PACK_MIGRATIONS, promptChainKeys, promptLocales } from '@hua/prompt-packs'
import { samples, type Sample } from './samples.ts'

const protocols = {
  'writing.screenplay': screenplayProtocols,
  'assets.extract': assetsExtractProtocols,
  'style.bind': styleProtocols,
  'writing.storyboard': storyboardProtocols,
  'production.storyboard_to_video': shotsCompileProtocols,
  'production.review': reviewProtocols,
  'production.watch': watchProtocols,
}

/** @returns 通过双语协议检查的七链预览及两条剧本链的成对输入。 */
export function prepare() {
  const { database, cleanup } = openTestDatabase()
  try {
    database.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' })
    database.registerBackupTable({ table: 'prompt_packages', entityType: 'prompt_package' })
    database.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS)
    const service = createPromptPacksService(database, (chain, locale) => protocols[chain][locale])
    const file = new URL('../../packages/content/prompt-packs/compact.json', import.meta.url)
    const compact = service.importPackage(readFileSync(file, 'utf8'))
    const pairs = promptChainKeys.flatMap(chain => promptLocales.map(locale => {
      const original = service.preview('builtin', chain, locale)
      const trial = service.preview(compact.id, chain, locale)
      const modules = service.readPackage(compact.id, chain, locale).modules
      assert(modules.length && modules.every(item => item.isEnabled))
      assert.equal(new Set(modules.map(item => item.name)).size, modules.length)
      assert.equal(original.system, trial.system)
      assert.equal(original.output, trial.output)
      assert.notEqual(original.modules, trial.modules)
      return { chain, locale, old: original.prompt, compact: trial.prompt }
    }))
    const calls: {
      sample: Sample, chain: 'assets.extract' | 'writing.storyboard', version: 'old' | 'compact',
      system: string, user: string,
    }[] = []
    for (const pair of pairs) {
      const { chain, locale } = pair
      if (locale !== 'zh-Hans' || (chain !== 'assets.extract' && chain !== 'writing.storyboard')) continue
      for (const sample of samples) {
        const user = JSON.stringify({
          ...(chain === 'writing.storyboard' && { instruction: '为整份剧本创作分镜，保留原文对白和事件顺序。' }),
          script: sample.script, assets: '',
        })
        for (const version of ['old', 'compact'] as const) {
          calls.push({ sample, chain, version, system: pair[version], user })
        }
      }
    }
    return { pairs, calls }
  } finally {
    cleanup()
  }
}
