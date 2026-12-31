/** 比较 PR 基线中已经合并的迁移。追加版本不影响已有版本的比较。 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { DATA_VERSION } from '../packages/foundation/db/src/data-version.ts'

const versionFile = 'hua/packages/foundation/db/src/data-version.ts'

function migrations(source: string): Map<string, string> {
  const file = ts.createSourceFile('migrations.ts', source, ts.ScriptTarget.Latest, true)
  const locals = new Map<string, ts.Node>()
  const arrays = new Map<string, ts.ArrayLiteralExpression>()
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) locals.set(statement.name.text, statement)
    if (!ts.isVariableStatement(statement)) continue
    for (const item of statement.declarationList.declarations) {
      if (!item.initializer || !ts.isIdentifier(item.name)) continue
      if (ts.isArrayLiteralExpression(item.initializer) && item.type?.getText().includes('ModuleMigration')) {
        arrays.set(item.name.text, item.initializer)
      } else {
        locals.set(item.name.text, item.initializer)
      }
    }
  }
  const entries = new Map<string, string>()
  for (const [name, array] of arrays) {
    for (const [index, element] of array.elements.entries()) {
      // 建表语句会插入同文件的列定义，迁移项也可能单独声明。
      const used = new Set<ts.Node>()
      function visit(node: ts.Node): void {
        if (ts.isIdentifier(node)) {
          const local = locals.get(node.text)
          if (local && !used.has(local)) {
            used.add(local)
            visit(local)
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(element)
      entries.set(`${name}@${String(index + 1)}`, [element, ...used].map(node => node.getText()).join('\n'))
    }
  }
  return entries
}

/**
 * @param base - 基线数据版本。
 * @param current - 工作树数据版本。
 * @param files - 基线存在且本次有改动的源文件，删除的文件以空串表示。
 * @returns 需要阻止合入的原因。
 */
export function checkDataVersionChange(base: number, current: number, files: readonly { path: string; before: string; after: string }[]): string[] {
  if (!Number.isSafeInteger(current) || current < 1 || current < base) return ['DATA_VERSION 必须是正整数且不能降低']
  if (current > base) return []
  const errors: string[] = []
  for (const { path, before, after } of files) {
    if (!before.includes('ModuleMigration')) continue
    const next = migrations(after)
    for (const [key, content] of migrations(before)) {
      if (next.get(key) !== content) errors.push(`${path} 的 ${key} 已合并。请保留原迁移并追加版本，或递增 ${versionFile} 中的 DATA_VERSION。`)
    }
  }
  return errors
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const base = process.env.PR_BASE_SHA
  if (!base) throw new Error('请设置 PR_BASE_SHA 为合入目标的提交 SHA')
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' })
  const previous = (path: string) => git('show', `${base}:${path}`)
  const existed = git('ls-tree', '--name-only', base, '--', versionFile)
  const oldVersion = existed ? Number(/export const DATA_VERSION = (\d+)\s*$/mu.exec(previous(versionFile))?.[1]) : 0
  if (!Number.isSafeInteger(oldVersion)) throw new Error(`无法读取基线 ${versionFile} 的 DATA_VERSION`)
  const changes = git('diff', '--no-renames', '--name-status', '-z', '--diff-filter=MD', base, '--', 'hua/packages/*/*/src/*.ts').split('\0')
  const files = []
  for (let i = 0; i + 1 < changes.length; i += 2) {
    const path = changes[i + 1]
    if (!path) throw new Error('无法读取迁移文件路径')
    files.push({ path, before: previous(path), after: changes[i] === 'D' ? '' : readFileSync(path, 'utf8') })
  }
  const errors = checkDataVersionChange(oldVersion, DATA_VERSION, files)
  if (errors.length) throw new Error(errors.join('\n'))
}
