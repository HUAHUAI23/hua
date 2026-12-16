import { join } from 'node:path'
import { ConnectionIdSchema, ModelKeySchema, CanvasIdSchema, NodeIdSchema } from '@hua/contracts'
import { HuaDatabase } from '@hua/db'
import type { GenTaskDependencies } from '../src/index.ts'

export const model = ModelKeySchema.parse('image/test/demo')
export const connectionId = ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002')
export const origin = {
  kind: 'canvas_node' as const,
  canvasId: CanvasIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b003'),
  nodeId: NodeIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b004'),
  initiator: { author: 'person' as const },
}

export const validate: GenTaskDependencies['validate'] = draft => ({
  model: draft.model, kind: 'image', params: {}, media: [], config: {}, parsedConfig: {}, mode: 'sync', pricingInput: {},
})

export const binding = {
  id: connectionId, kind: 'image', source: 'byok', upstream: 'fake', format: 'fake', baseUrl: 'https://fake.invalid',
  models: [String(model)], weight: 1, enabled: true, health: 'healthy', healthScore: 1,
} as const

export const routeResolver = {
  resolve: (_record: unknown, taskId: string, submissionToken: string) => ({
    taskId, submissionToken, source: binding.source, connectionId, format: binding.format,
  }),
}

export function reopen(path: string, home: string) {
  return HuaDatabase.open({ path, backupDirectory: join(home, 'backups'), backupRetention: 7, busyTimeoutMs: 5_000, backupCheckIntervalMs: 60_000 })
}
