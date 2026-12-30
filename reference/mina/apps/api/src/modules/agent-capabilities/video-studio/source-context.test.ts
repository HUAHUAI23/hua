import { readTools } from './tools/read'
import type { ProductionPorts } from './ports'
import { expect, test } from 'bun:test'
import type { ToolContext } from '../../agent-kernel/public/capability'
import { resolveAttachments, callerContextOf } from './tools/shared'

test('writing inherits the current task sources only and supports an explicit empty selection', async () => {
  const context = {
    sourceContext: async () => ({ words: 'Keep the last chapter', goal: 'Ten minutes', handles: ['doc', 'image'] }),
    attachment: async (handle: string) => ({ ref: handle, name: handle, kind: handle === 'doc' ? 'file' : 'image' }),
    objectiveId: 'task',
  } as unknown as ToolContext
  const inherited = await resolveAttachments(context, undefined)
  expect(inherited).toMatchObject({ attachments: [{ mediaObjectId: 'doc' }, { mediaObjectId: 'image' }] })
  expect(await resolveAttachments(context, [])).toEqual({ attachments: [] })
  expect(await resolveAttachments(context, ['image'])).toMatchObject({ attachments: [{ mediaObjectId: 'image' }] })
  expect('problem' in (await resolveAttachments(context, ['outside']))).toBe(true)
  const source = (await callerContextOf(context)).context!
  expect(source.brief).toContain('Ten minutes')
  expect(source.personWords).toBe('Keep the last chapter')
  expect(source.sourceScope).toBe('task')
})

test('adaptation report verifies excerpts and separates visual inference from text evidence', async () => {
  const tool = readTools({
    reader: { document: async () => ({ text: '河畔', version: 2, currentVersion: 3 }) },
  } as unknown as ProductionPorts).find((t) => t.name === 'compare_adaptation')!
  const context = {
    existingWorkspace: () => ({}),
    sourceRange: async () => ({ text: '河边', totalCharacters: 2 }),
    attachment: async () => ({ kind: 'image', ref: 'picture' }),
  } as unknown as ToolContext
  const claim = { handle: 'message:1', offset: 0, quote: '河边', passageOffset: 0, passage: '河畔', interpretation: 'synonym' }
  const result = await tool.execute(
    context,
    tool.parameters.parse({
      version: 2,
      comparisons: [claim, { ...claim, quote: '海边' }],
      visualEvidence: [{ handle: 'i', observed: 'blue', interpretation: 'cold' }],
    }),
  )
  expect(result).toMatchObject({
    status: 'ok',
    data: {
      version: 2,
      currentVersion: 3,
      comparisons: [{ sourceMatched: true, passageMatched: true }, { sourceMatched: false }],
      visuals: [{ mediaObjectId: 'picture', verified: false }],
    },
  })
})
