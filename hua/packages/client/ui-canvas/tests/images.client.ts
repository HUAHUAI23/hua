import { ModelKeySchema } from '@hua/contracts'
import { newGenTaskId, newMediaObjectId } from '@hua/ids'
import { vi } from 'vitest'
import type { Images } from '../src/client/preview-host.ts'
import type { ImageModel, ImageTask } from '../src/types.ts'

export const models: ImageModel[] = [{
  key: ModelKeySchema.parse('image/openai/gpt-image-1'), displayName: 'GPT image 1',
  fields: [{ key: 'quality', options: ['low', 'medium', 'high'], initial: 'medium' }],
}]

export function imageService() {
  const task: ImageTask = { id: newGenTaskId(), status: 'succeeded', mediaIds: [newMediaObjectId()] }
  return {
    models: vi.fn<Images['models']>().mockResolvedValue(models),
    run: vi.fn<Images['run']>().mockResolvedValue(task),
    read: vi.fn<Images['read']>(),
  }
}
