import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('includes workspace and split tools and their project references in the Host build', () => {
  const config: unknown = JSON.parse(readFileSync(new URL('../tsconfig.host.json', import.meta.url), 'utf8'))
  expect(config).toHaveProperty('files', expect.arrayContaining([
    'src/workspaces.ts', 'src/written-directory.ts', 'src/split.ts', 'src/source.ts',
  ]))
  expect(config).toHaveProperty('references', expect.arrayContaining([
    { path: '../../content/documents' },
    { path: '../../content/playbooks' },
    { path: '../../../../packages/llm/llm' },
    { path: '../../../../packages/subagent/subagent' },
    { path: '../../../../packages/workspace/workspace' },
    { path: '../../../../packages/api/session-controller/tsconfig.host.json' },
    { path: '../../../../packages/api/workspace-controller/tsconfig.host.json' },
  ]))
})
