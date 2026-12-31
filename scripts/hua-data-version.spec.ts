import { expect, it } from 'vitest'
import { checkDataVersionChange } from '../hua/scripts/check-data-version.ts'

const before = `
const column = 'episodes_json TEXT NOT NULL'
const columns = column + ' CHECK (json_array_length(episodes_json) > 0)'
const first = { version: 1, up(db) { db.exec('CREATE TABLE scripts (' + columns + ')') } }
export const migrations: readonly ModuleMigration[] = [first, { version: 2, up(db) { db.exec('CREATE TABLE b(id)') } }]
export const local: readonly ModuleMigration[] = [{ version: 1, up(db) { db.exec('CREATE TABLE local(id)') } }]
`
const check = (after: string, version = 1) => checkDataVersionChange(1, version, [{ path: 'schema.ts', before, after }])

it('允许追加新迁移和修改无关常量', () => {
  expect(check(before.replace('} }]', '} }, { version: 3, up(db) {} }]') + 'const unrelated = 1')).toEqual([])
})

it.each([
  [before.replace('NOT NULL', ''), 'migrations@1'],
  [before.replace('> 0', '>= 0'), 'migrations@1'],
  [before.replace('scripts', 'script'), 'migrations@1'],
  [before.replace('b(id)', 'b(id TEXT)'), 'migrations@2'],
  [before.replace('local(id)', 'local(name)'), 'local@1'],
  ['', 'local@1'],
])('要求改动已合并迁移时递增版本 %#', (after, key) => {
  const errors = check(after).join('\n')
  expect(errors).toContain(key)
  expect(errors).toContain('递增')
  expect(errors).toContain('DATA_VERSION')
  expect(check(after, 2)).toEqual([])
})

it('拒绝降低版本或使用非法版本', () => {
  for (const value of [0, 1.5, Number.NaN]) expect(check(before, value)).toHaveLength(1)
  expect(checkDataVersionChange(2, 1, [])).toHaveLength(1)
})
