import { CanvasIdSchema } from '@hua/contracts'
import { newProjectId } from '@hua/ids'
import { expect, it } from 'vitest'
import { CanvasError, canvasProject, scopeProject } from '../src/index.ts'

const id = CanvasIdSchema.parse('018f4f4e-9d1a-7c3b-8a2d-6f5e4d3c2b1a')

it('reads the canvas project and treats a missing canvas as unscoped', () => {
  const projectId = newProjectId()
  expect(canvasProject({ get: () => ({ id, title: 't', projectId, createdAt: 1, updatedAt: 1 }) }, id)).toBe(projectId)
  expect(canvasProject({ get: () => ({ id, title: 't', createdAt: 1, updatedAt: 1 }) }, id)).toBeUndefined()
  expect(canvasProject({ get() { throw new CanvasError('missing', 'HUA_CANVAS_NOT_FOUND') } }, id)).toBeUndefined()
  const failure = new CanvasError('storage', 'HUA_CANVAS_STORAGE_FAILED')
  expect(() => canvasProject({ get() { throw failure } }, id)).toThrow(failure)
})

it('resolves project scopes directly and canvas scopes through the canvas service', () => {
  const projectId = newProjectId()
  const canvas = { get: () => ({ id, title: 't', projectId, createdAt: 1, updatedAt: 1 }) }
  expect(scopeProject({ get() { throw new Error('unused') } }, 'project', projectId)).toBe(projectId)
  expect(scopeProject(canvas, 'canvas', id)).toBe(projectId)
})
