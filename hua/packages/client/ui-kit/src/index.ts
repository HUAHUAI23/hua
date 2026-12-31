/** Shared, read-only presentation of the persisted generation request. */
export function apply(): void {}

/** Only these fields from the submitted task may reach the inspector and the conversation card. */
export interface SubmittedGeneration {
  readonly planned?: boolean
  readonly cloudService?: boolean
  readonly serviceName?: string
  readonly model: string
  readonly prompt: string
  readonly resolution?: string
  readonly ratio?: string
  readonly durationSeconds?: number
  readonly references: readonly {
    readonly kind: 'image' | 'video' | 'audio'
    readonly role: 'first_frame' | 'last_frame' | 'reference' | 'input'
    readonly url?: string
  }[]
}

type ParametersRecord = Readonly<Record<string, unknown>>

interface GenerationInput {
  readonly model?: string | undefined
  readonly params?: ParametersRecord
  readonly media?: readonly {
    readonly mediaObjectId?: string | undefined
    readonly kind: 'image' | 'video' | 'audio'
    readonly role?: 'first_frame' | 'last_frame' | 'reference' | 'input'
  }[]
}

/**
 * @param task - Bound task with resolved defaults or the inputs saved before task creation.
 * @returns Copyable values and local media paths in submission order. Provider payloads stay on the Host.
 */
export function submittedGeneration(task: GenerationInput | {
  readonly serviceName?: string
  readonly source?: 'cloud' | 'byok'
  readonly model: string
  readonly draft: GenerationInput
  readonly config: ParametersRecord
}): SubmittedGeneration {
  const planned = !('draft' in task)
  const { params, media } = planned ? task : task.draft
  const config: ParametersRecord = planned ? {} : task.config
  const nested = config.params
  function field(key: string): unknown {
    const prepared: unknown = nested && typeof nested === 'object' ? Reflect.get(nested, key) : undefined
    return prepared ?? config[key] ?? params?.[key]
  }
  function text(...keys: string[]) {
    for (const key of keys) {
      const value = field(key)
      if (typeof value === 'string' && value.trim()) return value
    }
    return undefined
  }
  const resolution = text('resolution', 'imageSize', 'size')
  const ratio = text('aspectRatio', 'ratio')
  const duration = field('durationSeconds') ?? field('duration')
  return {
    ...(planned && { planned }),
    ...(!planned && task.serviceName && { serviceName: task.serviceName }),
    ...(!planned && task.serviceName && task.source === 'cloud' && { cloudService: true }),
    model: task.model ?? '',
    prompt: typeof params?.prompt === 'string' ? params.prompt : '',
    ...(resolution && { resolution }),
    ...(ratio && { ratio }),
    ...(typeof duration === 'number' && Number.isFinite(duration) && (duration > 0 || duration === -1) && { durationSeconds: duration }),
    references: (media ?? []).map(({ kind, role, mediaObjectId }) => ({
      kind, role: role ?? 'reference', ...(mediaObjectId && { url: '/hua/media/' + encodeURIComponent(mediaObjectId) }),
    })),
  }
}
