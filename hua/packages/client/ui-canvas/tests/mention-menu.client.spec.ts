import { expect, it } from 'vitest'
import { newCanvasId, newProjectId } from '@hua/ids'
import { arrangeReferences, listMentionDocuments } from '../src/client/mention-menu.ts'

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
  expect(arrangeReferences(inputs, profile, '', true, 'C:/hua/profiles/hua/')).toEqual([session, folder, nested])
  expect(arrangeReferences(inputs, profile, name, false, profile)).toEqual(inputs)
})

it('keeps root files in an ordinary workspace with the same profile suffix', () => {
  const workspace = '/work/client/profiles/hua'
  expect(arrangeReferences(rows, workspace, '', false, '/home/user/.hua/profiles/hua')).toEqual(rows)
  expect(arrangeReferences(rows, workspace, '', false)).toEqual(rows)
})

it('includes the current canvas and its project without sibling canvas documents', async () => {
  const id = newCanvasId()
  const projectId = newProjectId()
  const local = { title: '画布大纲', kind: 'canvas', id }
  const shared = { title: '作品设定', kind: 'project', id: projectId }
  const sibling = { ...local, id: newCanvasId() }
  const candidates = (query: string) => listMentionDocuments({ id, projectId }, query, async scope =>
    [local, shared, sibling].filter(doc => doc.kind === scope.kind && doc.id === scope.id))
  expect(await candidates('')).toEqual([local, shared])
  expect(await candidates(local.title)).toEqual([local])
  expect(await candidates(shared.title)).toEqual([shared])
})
