import { expect, test } from 'bun:test'
import type { TaskConfig } from '@mina/contracts/modules/tasks'
import { equivalentGenerationConfig } from './reusable-generation'

const config = (): TaskConfig => ({ kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: '陈尘监控员造型',
  params: { size: '1024x1024', count: 1 }, media: { inputImages: [{ kind: 'image', role: 'reference_image', mediaObjectId: 'media-1',
    url: 'https://example.test/old-signed-url', source: { type: 'workflow_run_output', workflowId: 'wf', nodeId: 'base', workflowRunId: 'old' } }],
    referenceImages: [], referenceAudios: [], referenceVideos: [] } })

test('reuse compares actual inputs and settings, ignoring only provenance, object key order and regenerated signed URLs', () => {
  const original = config()
  const current = config()
  current.params = { count: 1, size: '1024x1024' }
  current.media.inputImages[0]!.url = 'https://example.test/new-signed-url'
  current.media.inputImages[0]!.source = { type: 'media_object', mediaObjectId: 'media-1' }
  expect(equivalentGenerationConfig(current, original)).toBe(true)
  for (const mutate of [
    (item: TaskConfig) => { item.prompt += '修改' },
    (item: TaskConfig) => { item.params.count = 2 },
    (item: TaskConfig) => { item.model = 'different' },
    (item: TaskConfig) => { item.media.inputImages[0]!.mediaObjectId = 'media-2' },
    (item: TaskConfig) => { item.media.inputImages.push({ ...item.media.inputImages[0]! }) },
  ]) {
    const changed = config(); mutate(changed)
    expect(equivalentGenerationConfig(changed, original)).toBe(false)
  }
})
