/**
 * The tasks module's door into 真人素材备案 (docs/design/media-review). A real-person video task picks
 * a review space when it is created (the space of the connection it would be sent to), registers its
 * reviewed inputs there, waits in `preparing` until they are ready, then sends the registered
 * references and stays on connections that see the same space.
 */
import { createHash } from 'node:crypto'

import type { MediaReviewConnection } from '@mina/contracts/modules/media-review'
import type { MediaInput, Task, TaskMediaConfig } from '@mina/contracts/modules/tasks'
import { AiUpstreamSchema, type AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import { digest } from '../../lib/content-digest'
import { HttpError } from '../../lib/http/http-error'
import { getTaskExecutionBinding } from '../tasks/execution-binding'
import type { ParsedTask } from '../tasks/models/model-spec'
import { ProviderRequestNotSentError } from '../tasks/providers/provider'
import type { ChannelSelector, ConnectionFilter } from '../tasks/routing/channel-selector'
import type { TaskMediaReview, TaskReviewCheck } from '../tasks/task-media-review.port'
import type { MediaReviewRepository, ReviewAttachment, StoredReviewBinding } from './media-review.repository'
import type { ReviewDriver, ReviewDriverRegistry, ReviewMedium, ReviewRefusal } from './review-driver'

/** Registering is asynchronous with no promised duration on the upstream's side; past this the task gives up. */
const DEFAULT_PREPARATION_TIMEOUT_SECONDS = 30 * 60

const SINGLE_SLOTS = ['firstFrame', 'lastFrame'] as const
const LIST_SLOTS = ['inputImages', 'referenceImages', 'referenceVideos', 'referenceAudios'] as const

type Slot = typeof SINGLE_SLOTS[number] | typeof LIST_SLOTS[number]

const slotInputs = (media: TaskMediaConfig): Array<{ slot: Slot; index: number; input: MediaInput }> => [
  ...SINGLE_SLOTS.flatMap(slot => (media[slot] ? [{ slot, index: 0, input: media[slot]! }] : [])),
  ...LIST_SLOTS.flatMap(slot => media[slot].map((input, index) => ({ slot, index, input }))),
]

const mediaObjectIdOf = (input: MediaInput): string | undefined =>
  input.mediaObjectId ?? (input.source?.type === 'media_object' ? input.source.mediaObjectId : undefined)

const connectionKey = (connection: MediaReviewConnection): string => `${connection.type}:${connection.id}`

/** A task's review space as stored on the task: the upstream and the space it names. */
export const encodeReviewSpace = (upstream: AiUpstream, spaceKey: string): string => `${upstream}:${spaceKey}`
export const decodeReviewSpace = (value: string | undefined): { upstream: AiUpstream; spaceKey: string } | undefined => {
  if (!value) return undefined
  const separator = value.indexOf(':')
  const upstream = AiUpstreamSchema.safeParse(value.slice(0, separator))
  return separator > 0 && upstream.success ? { upstream: upstream.data, spaceKey: value.slice(separator + 1) } : undefined
}

const REFUSAL_CODES: Record<ReviewRefusal['reason'], string> = {
  format: 'MEDIA_REVIEW_IMAGE_FORMAT',
  file_size: 'MEDIA_REVIEW_IMAGE_FILE_SIZE',
  dimensions: 'MEDIA_REVIEW_IMAGE_DIMENSIONS',
  aspect_ratio: 'MEDIA_REVIEW_IMAGE_ASPECT_RATIO',
}

export interface TaskMediaReviewOptions {
  /** Whether a canvas is in real-person mode for its owner: canvas, then project, otherwise off. */
  realPersonMode(accountId: string, workflowId: string): Promise<boolean>
  /** What is stored about the account's media files (format, size, pixels), for the upstream's published limits. */
  mediaFacts?(accountId: string, mediaObjectIds: readonly string[]): Promise<ReadonlyMap<string, Omit<ReviewMedium, 'kind'>>>
  preparationTimeoutSeconds?: number
}

export class MediaReviewTaskPort implements TaskMediaReview {
  constructor(
    private readonly repository: MediaReviewRepository,
    private readonly drivers: ReviewDriverRegistry,
    private readonly selector: Pick<ChannelSelector, 'forSubmit'>,
    private readonly options: TaskMediaReviewOptions,
  ) {}

  async plan(task: Task, parsed: ParsedTask<Record<string, unknown>>, context: { workflowId?: string }): Promise<string | undefined> {
    if (task.kind !== 'video_generation' || !context.workflowId) return undefined
    const authorization = getTaskExecutionBinding(task).authorization
    const currentMode = await this.options.realPersonMode(task.accountId, context.workflowId)
    if (authorization && (authorization.workflowId !== context.workflowId || currentMode !== authorization.realPersonMode
      || authorization.mediaHash !== digest(task.config.media))) {
      throw new HttpError(409, 'GENERATION_AUTHORIZATION_CHANGED', 'The real-person mode or authorized media changed.')
    }
    // Nothing to register: a prompt-only video is the same in real-person mode.
    if (!slotInputs(task.config.media).length) return undefined
    if (!currentMode) return undefined
    if (!this.drivers.supportsAnywhere(task.model)) {
      throw new HttpError(409, 'REAL_PERSON_MODEL_UNSUPPORTED', { fallbackMessage: `${task.model} cannot run in real-person mode.`, params: { model: task.model } })
    }
    const pool = getTaskExecutionBinding(task).source === 'user' ? { accountId: task.accountId } : { platform: true as const }
    const usable = new Map((await this.repository.listBindings(pool))
      .filter(binding => binding.status === 'ready' && binding.spaceKey && this.drivers.find(binding.upstream)?.supports(task.model))
      .map(binding => [connectionKey(binding.connection), binding]))
    let chosen: StoredReviewBinding | undefined
    try {
      const attempts = await this.selector.forSubmit(task, parsed, connection => usable.has(connectionKey(connection)))
      const first = attempts[0]?.connection
      chosen = first ? usable.get(connectionKey(first)) : undefined
    } catch (error) {
      if (!(error instanceof ProviderRequestNotSentError)) throw error
    }
    if (!chosen?.spaceKey) throw new HttpError(409, 'REAL_PERSON_UNAVAILABLE', 'Real-person mode has no video connection with working media review.')
    const driver = this.drivers.find(chosen.upstream)!
    // Inputs this upstream does not review (audio, say) go as they are.
    const attachments = this.attachments(task, driver)
    if (!attachments.length) return undefined
    await this.assertAdmissible(task, driver, attachments)
    return encodeReviewSpace(chosen.upstream, chosen.spaceKey)
  }

  /**
   * A file the upstream's published limits rule out fails the task now, before anything is held or
   * uploaded, naming which input and what the limit is (docs/design/media-review/binding-resilience.md).
   */
  private async assertAdmissible(task: Task, driver: ReviewDriver, attachments: readonly ReviewAttachment[]): Promise<void> {
    if (!driver.refuses || !this.options.mediaFacts) return
    const ids = attachments.flatMap(item => item.mediaObjectId ? [item.mediaObjectId] : [])
    const facts = ids.length ? await this.options.mediaFacts(task.accountId, ids) : new Map()
    for (const [index, item] of attachments.entries()) {
      const known = item.mediaObjectId ? facts.get(item.mediaObjectId) : undefined
      const refusal = known ? driver.refuses({ kind: item.kind, ...known }) : undefined
      if (!refusal) continue
      throw new HttpError(422, REFUSAL_CODES[refusal.reason], {
        fallbackMessage: `Image ${index + 1} cannot be registered for real-person mode (${refusal.reason}).`,
        params: { position: index + 1, ...refusal.params },
      })
    }
  }

  /**
   * Registers a finished video's last frame ahead of the continuation that will open on it (docs/design/agent-plaza/37 §4),
   * in the space the video itself was registered in, or else the first working one for its model. Nothing is
   * registered outside real-person mode, or for a frame the upstream's published limits rule out: the continuation's
   * own preparation then reports it, naming the image. Returns whether a registration was made or reused.
   */
  async preregister(input: { task: Task; workflowId: string; mediaObjectIds: readonly string[] }): Promise<boolean> {
    const { task } = input
    // Restricted runs register the selected tail, if needed, at consumption. A later canvas edit
    // cannot create a new registration for an earlier run.
    if (getTaskExecutionBinding(task).authorization) return false
    if (!input.mediaObjectIds.length || !(await this.options.realPersonMode(task.accountId, input.workflowId))) return false
    let space = decodeReviewSpace(getTaskExecutionBinding(task).reviewSpace)
    if (!space) {
      const pool = getTaskExecutionBinding(task).source === 'user' ? { accountId: task.accountId } : { platform: true as const }
      const binding = (await this.repository.listBindings(pool))
        .find(candidate => candidate.status === 'ready' && candidate.spaceKey && this.drivers.find(candidate.upstream)?.supports(task.model))
      space = binding?.spaceKey ? { upstream: binding.upstream, spaceKey: binding.spaceKey } : undefined
    }
    const driver = space ? this.drivers.find(space.upstream) : undefined
    if (!space || !driver || !driver.reviews(task.model, { kind: 'image', role: 'reference_image' })) return false
    const facts = this.options.mediaFacts ? await this.options.mediaFacts(task.accountId, input.mediaObjectIds) : new Map()
    const admissible = input.mediaObjectIds.filter(id => {
      const known = facts.get(id)
      return !(known && driver.refuses?.({ kind: 'image', ...known }))
    })
    if (!admissible.length) return false
    await this.repository.attach({ accountId: task.accountId, upstream: space.upstream, spaceKey: space.spaceKey,
      items: admissible.map((mediaObjectId, slotIndex) => ({ slot: 'referenceImages', slotIndex, kind: 'image' as const, subjectKey: `mo:${mediaObjectId}`, mediaObjectId })) })
    return true
  }

  async attach(task: Task): Promise<void> {
    const authorization = getTaskExecutionBinding(task).authorization
    if (authorization && (!authorization.realPersonMode || authorization.mediaHash !== digest(task.config.media)
      || !await this.options.realPersonMode(task.accountId, authorization.workflowId))) {
      throw new HttpError(409, 'GENERATION_AUTHORIZATION_CHANGED', 'Permission to register these media was withdrawn.')
    }
    const space = decodeReviewSpace(getTaskExecutionBinding(task).reviewSpace)
    const driver = space ? this.drivers.find(space.upstream) : undefined
    if (!space || !driver) return
    await this.repository.attach({ taskId: task.id, accountId: task.accountId, upstream: space.upstream, spaceKey: space.spaceKey, items: this.attachments(task, driver) })
  }

  async check(task: Task): Promise<TaskReviewCheck> {
    const authorization = getTaskExecutionBinding(task).authorization
    if (authorization && (!authorization.realPersonMode || !await this.options.realPersonMode(task.accountId, authorization.workflowId))) {
      return { state: 'failed', code: 'GENERATION_AUTHORIZATION_CHANGED', message: 'Permission to register these media was withdrawn.' }
    }
    const space = decodeReviewSpace(getTaskExecutionBinding(task).reviewSpace)
    if (!space) return { state: 'ready' }
    let uses = await this.repository.usesOf(task.id)
    if (!uses.length) {
      await this.attach(task)
      uses = await this.repository.usesOf(task.id)
      if (!uses.length) return { state: 'ready' }
    }
    const rejectedUses = uses.filter(use => use.review.status === 'rejected')
    if (rejectedUses.length) {
      // Which inputs, numbered as the task's registered inputs are; the last frame of a continued shot is named as
      // such, so the fix (render that shot again, or make this a cut) is plain (docs/design/agent-plaza/37 §4).
      const inputs = slotInputs(task.config.media)
      const registered = inputs.filter(({ slot, index }) => uses.some(use => use.slot === slot && use.slotIndex === index))
      const named = rejectedUses.map(use => {
        const position = registered.findIndex(entry => entry.slot === use.slot && entry.index === use.slotIndex) + 1
        const input = registered[position - 1]?.input
        const tailOf = input?.metadata?.sourceLastFrameVideoResourceId !== undefined && input.source && 'nodeId' in input.source ? input.source.nodeId : undefined
        return { position, ...(tailOf ? { tailOf } : {}) }
      }).filter(entry => entry.position > 0).sort((left, right) => left.position - right.position)
      const tail = named.find(entry => entry.tailOf)
      return { state: 'failed', code: tail ? 'MEDIA_REVIEW_TAIL_REJECTED' : 'MEDIA_REVIEW_REJECTED',
        message: `${rejectedUses.length} medium(s) did not pass media review${named.length ? `: image ${named.map(entry => `${entry.position}${entry.tailOf ? ' (the last frame of the shot this one continues)' : ''}`).join(', ')}` : ''}.`,
        params: { count: rejectedUses.length, ...(named.length ? { positions: named.map(entry => entry.position).join(', ') } : {}),
          ...(tail?.tailOf ? { continuedNodeId: tail.tailOf, tailPosition: tail.position } : {}) } }
    }
    const failed = uses.find(use => use.review.status === 'failed')
    if (failed) return { state: 'failed', code: 'MEDIA_REVIEW_FAILED', message: `Media review failed (${failed.review.errorCode ?? 'transient'}): ${failed.review.errorDetail ?? ''}`.trim() }
    const ready = uses.filter(use => use.review.status === 'ready').length
    if (ready === uses.length) return { state: 'ready' }
    const elapsedSeconds = (Date.now() - new Date(task.createdAt).getTime()) / 1000
    if (elapsedSeconds > (this.options.preparationTimeoutSeconds ?? DEFAULT_PREPARATION_TIMEOUT_SECONDS)) {
      return { state: 'failed', code: 'MEDIA_REVIEW_TIMEOUT', message: 'Media review did not finish in time.' }
    }
    // Every connection that could register for this space stopped working: waiting cannot help.
    if (!(await this.repository.listReadyBindings(space.upstream, space.spaceKey)).length) {
      return { state: 'failed', code: 'MEDIA_REVIEW_UNAVAILABLE', message: 'No working media review settings remain for this task\'s space.' }
    }
    return { state: 'pending', total: uses.length, ready }
  }

  async progress(task: Task): Promise<{ total: number; ready: number } | undefined> {
    const uses = await this.repository.usesOf(task.id)
    return uses.length ? { total: uses.length, ready: uses.filter(use => use.review.status === 'ready').length } : undefined
  }

  async resolve(task: Task): Promise<Task> {
    const space = decodeReviewSpace(getTaskExecutionBinding(task).reviewSpace)
    if (!space) return task
    const driver = this.drivers.find(space.upstream)
    if (!driver) throw new ProviderRequestNotSentError('MEDIA_REVIEW_UNAVAILABLE')
    const uses = new Map((await this.repository.usesOf(task.id)).map(use => [`${use.slot}:${use.slotIndex}`, use.review]))
    const swap = (slot: Slot, index: number, input: MediaInput): MediaInput => {
      if (!driver.reviews(task.model, { kind: input.kind, role: input.role })) return input
      const review = uses.get(`${slot}:${index}`)
      // Never the original: a real-person task without its registration is not sent at all.
      if (review?.status !== 'ready' || !review.ref || review.spaceKey !== space.spaceKey || review.upstream !== space.upstream) {
        throw new ProviderRequestNotSentError('MEDIA_REVIEW_NOT_READY')
      }
      return { ...input, url: review.ref }
    }
    const media = task.config.media
    return {
      ...task,
      config: {
        ...task.config,
        media: {
          ...media,
          ...(media.firstFrame ? { firstFrame: swap('firstFrame', 0, media.firstFrame) } : {}),
          ...(media.lastFrame ? { lastFrame: swap('lastFrame', 0, media.lastFrame) } : {}),
          inputImages: media.inputImages.map((input, index) => swap('inputImages', index, input)),
          referenceImages: media.referenceImages.map((input, index) => swap('referenceImages', index, input)),
          referenceVideos: media.referenceVideos.map((input, index) => swap('referenceVideos', index, input)),
          referenceAudios: media.referenceAudios.map((input, index) => swap('referenceAudios', index, input)),
        },
      },
    }
  }

  async accept(task: Task): Promise<ConnectionFilter | undefined> {
    const space = decodeReviewSpace(getTaskExecutionBinding(task).reviewSpace)
    if (!space) return undefined
    const bindings = await this.repository.listReadyBindings(space.upstream, space.spaceKey)
    if (!bindings.length) throw new ProviderRequestNotSentError('MEDIA_REVIEW_UNAVAILABLE')
    const allowed = new Set(bindings.map(binding => connectionKey(binding.connection)))
    return connection => allowed.has(connectionKey(connection))
  }

  private attachments(task: Task, driver: ReviewDriver): ReviewAttachment[] {
    return slotInputs(task.config.media).flatMap(({ slot, index, input }) => {
      if (!driver.reviews(task.model, { kind: input.kind, role: input.role })) return []
      const mediaObjectId = mediaObjectIdOf(input)
      return [mediaObjectId
        ? { slot, slotIndex: index, kind: input.kind, subjectKey: `mo:${mediaObjectId}`, mediaObjectId }
        : { slot, slotIndex: index, kind: input.kind, subjectKey: `url:${createHash('sha256').update(input.url).digest('hex')}`, sourceUrl: input.url }]
    })
  }
}
