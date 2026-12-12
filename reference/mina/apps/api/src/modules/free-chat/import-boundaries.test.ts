import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : []
})
const imports = (path: string) => [...readFileSync(path, 'utf8').matchAll(/from '([^']+)'/g)].map(match => match[1]!)

describe('free chat module boundaries (docs/design/free-chat/README D12)', () => {
  test('free chat drives the chat runtime but never reaches into workbench agents', () => {
    for (const file of files(import.meta.dir)) {
      for (const specifier of imports(file)) {
        expect(specifier, file).not.toMatch(/modules\/(agent|series|screenwriting|market)\/|^\.\.\/\.\.\/(agent|series|screenwriting|market)\//)
      }
    }
  })

  test('the chat runtime and the agents never import free chat', () => {
    for (const dir of ['../chat', '../agent']) {
      for (const file of files(join(import.meta.dir, dir))) {
        for (const specifier of imports(file)) expect(specifier, file).not.toContain('free-chat/')
      }
    }
  })
})
