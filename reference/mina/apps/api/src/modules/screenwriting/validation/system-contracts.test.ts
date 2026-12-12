import { expect,test } from 'bun:test'
import { ScriptCheckResultSchema } from '@mina/contracts/modules/screenwriting'
import { runScriptSystemContracts } from './system-contracts'
import { decideScriptValidation } from './policy'
import type { ValidationContext } from './core'
const context = (content: string): ValidationContext => ({ accountId: 'author', locale: 'zh-Hans', when: 'after_write', step: 2,
  documents: [{ id: 'outline', docType: 'episode_beatsheet', revision: 1, episodeNumber: 1, content }], facts: {} })
const targets = [{ documentId: 'outline', docType: 'episode_beatsheet', sectionId: 'sec_body' }]
test('arbitrary creative notation and missing method fields never affect adoption', () => {
  for (const content of ['自由的一句话。', '☁ 人物＝阿岚\n无对白。', '$schema\n#ep 任意标题\nQDN 不适用', '```json\n{"自定":true}\n```']) {
    const results = runScriptSystemContracts({ context: context(content), targets })
    results.forEach(result => ScriptCheckResultSchema.parse(result))
    expect(decideScriptValidation({ results }).action).toBe('ready')
  }
})
test('missing and mismatched document targets cannot be adopted', () => {
  for (const ctx of [{ ...context('正文'), documents: [] }, { ...context('正文'), documents: [{ ...context('正文').documents[0]!, docType: 'another_document' }] }]) {
    expect(decideScriptValidation({ results: runScriptSystemContracts({ context: ctx, targets }) }).action).toBe('needs_edit')
  }
})
test('empty output pauses for author edits without an automatic model repair', () => {
  const results = runScriptSystemContracts({ context: context(' \n\t'), targets })
  expect(results[0]).toMatchObject({ origin: 'system', effect: 'required', repair: 'none', status: 'fail' })
  expect(decideScriptValidation({ results })).toMatchObject({ action: 'needs_edit' })
})
test('document revisions produce stable integrity identities but fresh input hashes', () => {
  const before = runScriptSystemContracts({ context: context('现稿'), targets })[0]!
  const after = runScriptSystemContracts({ context: context('改稿'), targets })[0]!
  expect(before.checkId).toBe(after.checkId)
  expect(before.inputHash).not.toBe(after.inputHash)
})
