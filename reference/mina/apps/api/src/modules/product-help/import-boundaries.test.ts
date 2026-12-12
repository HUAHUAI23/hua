import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : []
})
const imports = (path: string) => [...readFileSync(path, 'utf8').matchAll(/from '([^']+)'/g)].map(match => match[1]!)

/** The domains the help assistant must stay out of (docs/design/assistants/02 §5). */
const FORBIDDEN = ['agent', 'chat', 'agent-kernel', 'agent-apps', 'agent-capabilities', 'workflows', 'series', 'screenwriting', 'knowledge', 'free-chat']

describe('help assistant module boundaries', () => {
  test('the help assistant is its own agent: it imports no agent, chat, canvas or knowledge module', () => {
    const pattern = new RegExp(`(modules/|^\\.\\./(\\.\\./)?)(${FORBIDDEN.join('|')})/`)
    for (const file of files(import.meta.dir)) {
      for (const specifier of imports(file)) expect(specifier, file).not.toMatch(pattern)
    }
  })

  test('nothing else imports the help assistant except its composition and the router', () => {
    const root = join(import.meta.dir, '..')
    for (const dir of readdirSync(root).filter(name => name !== 'product-help')) {
      const path = join(root, dir)
      if (!statSync(path).isDirectory()) continue
      for (const file of files(path)) {
        for (const specifier of imports(file)) expect(specifier, file).not.toContain('product-help/')
      }
    }
  })
})
