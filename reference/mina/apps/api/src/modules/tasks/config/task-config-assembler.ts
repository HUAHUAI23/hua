import type { TaskConfig } from '@mina/contracts/modules/tasks'

import type { ModelRegistry } from '../models/model-registry'
import type { PrepareConfigInput } from '../models/model-spec'
import { TaskConfigValidationError } from './validation-error'

export class TaskConfigAssembler {
  constructor(private readonly modelRegistry: ModelRegistry) {}

  mediaCapabilities(draft: PrepareConfigInput['draft']) {
    return this.modelRegistry.list().find(spec => spec.key.kind === draft.kind && spec.key.provider === draft.provider && spec.key.model === draft.model)?.capabilities.media
  }

  prepare(input: PrepareConfigInput): TaskConfig {
    const spec = this.modelRegistry.get(input.draft.kind, input.draft.provider, input.draft.model)
    if (!input.draft.prompt.trim() && !spec.isPromptOptional?.(input.draft.params)) {
      throw new TaskConfigValidationError('Prompt is required.')
    }
    return spec.prepareConfig(input)
  }
}
