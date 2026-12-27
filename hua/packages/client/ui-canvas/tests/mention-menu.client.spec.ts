import { expect, it } from 'vitest'
import { arrangeReferences } from '../src/client/mention-menu.ts'

const file = { name: 'package.json', icon: 'file' } as const
const session = { name: '创作', icon: 'session' } as const
const folder = { name: '素材/', icon: 'folder' } as const
const nested = { ...file, description: 'src' }
const rows = [file, folder, nested, session]

it('keeps unbound workspace order and promotes sessions in bound workspaces', () => {
  expect(arrangeReferences(rows, '/work', '', false)).toEqual(rows)
  expect(arrangeReferences(rows, '/work', '', true)).toEqual([session, file, folder, nested])
})

it.each(['cordis.yml', 'cordis.patch.yml', 'package.json', 'pnpm-workspace.yaml'])('keeps %s searchable', name => {
  const profile = 'C:\\hua\\profiles\\hua'
  const inputs = [{ ...file, name }, folder, nested, session]
  expect(arrangeReferences(inputs, profile, '', true)).toEqual([session, folder, nested])
  expect(arrangeReferences(inputs, profile, name, false)).toEqual(inputs)
})
