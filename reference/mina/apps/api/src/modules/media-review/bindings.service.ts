/**
 * A connection's review settings (备案配置): saving them runs the upstream's setup at once, so the
 * person sees whether real-person mode can work before leaving the dialog. A binding is `ready` only
 * when its credentials proved themselves and its space exists; anything else is `unavailable` with
 * the reason, and real-person mode cannot use it.
 */
import type {
  MediaReviewBinding,
  MediaReviewConnection,
  MediaReviewErrorCode,
  MediaReviewFailureDetail,
  SaveMediaReviewBinding,
} from '@mina/contracts/modules/media-review'
import { MediaReviewBindingSchema } from '@mina/contracts/modules/media-review'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import { HttpError } from '../../lib/http/http-error'
import { appLogger } from '../../lib/logger/logger'
import type { SecretBox } from '../../lib/crypto/secret-box'
import type { MediaReviewRepository, StoredReviewBinding } from './media-review.repository'
import { failureDetailOf, ReviewError, type ConnectionKey, type ReviewContext, type ReviewDriver, type ReviewDriverRegistry } from './review-driver'

/** Long enough for a slow OpenAPI round trip or two; the dialog waits for it. */
const SETUP_TIMEOUT_MS = 25_000

const secretAad = (bindingId: string): string => `media-review-binding:${bindingId}`

/** Who is asking: an account about its own connections, or an administrator about the platform's. */
export type BindingOwner = { accountId: string } | { platform: true }

/** What the review module needs to know about a connection it does not own. */
export interface ReviewConnectionDirectory {
  /** The connection's upstream when it exists and belongs to the owner; undefined otherwise. */
  upstreamOf(connection: MediaReviewConnection, owner: BindingOwner): Promise<AiUpstream | undefined>
  /** The key the connection calls its upstream with now, for drivers that register with it. */
  keyOf(connection: MediaReviewConnection, owner: BindingOwner): Promise<ConnectionKey | undefined>
}

const ownerOf = (binding: StoredReviewBinding): BindingOwner => binding.accountId ? { accountId: binding.accountId } : { platform: true }

export class MediaReviewBindingsService {
  constructor(
    private readonly repository: MediaReviewRepository,
    private readonly drivers: ReviewDriverRegistry,
    private readonly connections: ReviewConnectionDirectory,
    private readonly secretBox: SecretBox,
  ) {}

  async list(owner: BindingOwner): Promise<MediaReviewBinding[]> {
    return (await this.repository.listBindings(owner)).flatMap(binding => {
      const view = this.view(binding)
      return view ? [view] : []
    })
  }

  async save(owner: BindingOwner, connection: MediaReviewConnection, input: SaveMediaReviewBinding): Promise<MediaReviewBinding> {
    const upstream = await this.requireConnection(owner, connection)
    const driver = this.drivers.find(upstream)
    if (!driver || input.upstream !== upstream) {
      throw new HttpError(422, 'MEDIA_REVIEW_UPSTREAM_UNSUPPORTED', 'This connection\'s upstream cannot review media.')
    }
    const existing = await this.repository.findBinding(connection)
    const id = existing?.id ?? `media_review_binding_${crypto.randomUUID()}`
    const config = driver.configSchema.parse(input.config)
    const base = { id, connection, ...('accountId' in owner ? { accountId: owner.accountId } : {}), upstream, config: config as Record<string, unknown> }
    // The connection's own key is read when used, never copied here.
    if (driver.usesConnectionKey) return this.runSetup(await this.repository.saveBinding(base))
    // Leaving the secret out keeps the saved one, so changing the project never asks for the keys again.
    const secret = 'secret' in input && input.secret
      ? driver.secretSchema.parse(input.secret)
      : existing?.secret && existing.upstream === upstream ? this.openSecret(driver, existing) : undefined
    if (!secret) throw new HttpError(422, 'MEDIA_REVIEW_SECRET_REQUIRED', 'Enter the review credentials.')
    const saved = await this.repository.saveBinding({
      ...base,
      secret: this.secretBox.seal(JSON.stringify(secret), secretAad(id)),
      keyPreview: driver.secretPreview(secret),
    })
    return this.runSetup(saved)
  }

  /** Runs the setup again with the saved settings, after the person fixed something upstream. */
  async check(owner: BindingOwner, connection: MediaReviewConnection): Promise<MediaReviewBinding> {
    await this.requireConnection(owner, connection)
    const binding = await this.repository.findBinding(connection)
    if (!binding) throw this.notFound()
    return this.runSetup(binding)
  }

  async delete(owner: BindingOwner, connection: MediaReviewConnection): Promise<void> {
    await this.requireConnection(owner, connection)
    await this.repository.deleteBinding(connection)
  }

  /** The upstream context of a binding, for registering media through it. */
  async context(binding: StoredReviewBinding): Promise<{ driver: ReviewDriver; context: ReviewContext<unknown, unknown, unknown> } | undefined> {
    const driver = this.drivers.find(binding.upstream)
    if (!driver) return undefined
    const secret = driver.usesConnectionKey
      ? await this.connections.keyOf(binding.connection, ownerOf(binding))
      : binding.secret ? this.openSecret(driver, binding) : undefined
    if (!secret) return undefined
    return {
      driver,
      context: {
        config: driver.configSchema.parse(binding.config),
        secret: driver.secretSchema.parse(secret),
        state: binding.state ? driver.stateSchema.parse(binding.state) : undefined,
      },
    }
  }

  /** A failure about the settings themselves: real-person mode stops using this binding at once. */
  async reportFailure(binding: StoredReviewBinding, code: MediaReviewErrorCode, detail?: MediaReviewFailureDetail): Promise<void> {
    appLogger.warn({ bindingId: binding.id, upstream: binding.upstream, code, detail }, 'Media review settings stopped working.')
    await this.repository.markUnavailable(binding.id, code, detail)
  }

  view(binding: StoredReviewBinding): MediaReviewBinding | undefined {
    const driver = this.drivers.find(binding.upstream)
    if (!driver) return undefined
    const config = driver.configSchema.safeParse(binding.config)
    if (!config.success) return undefined
    const state = binding.state ? driver.stateSchema.safeParse(binding.state) : undefined
    return MediaReviewBindingSchema.parse({
      connection: binding.connection,
      upstream: binding.upstream,
      config: config.data,
      ...(binding.keyPreview ? { keyPreview: binding.keyPreview } : {}),
      status: binding.status,
      ...(binding.errorCode ? { errorCode: binding.errorCode } : {}),
      ...(binding.errorDetail && binding.status === 'unavailable' ? { errorDetail: binding.errorDetail } : {}),
      ...(state?.success && binding.status === 'ready' ? { spaceLabel: driver.spaceLabel(config.data, state.data) } : {}),
      ...(binding.checkedAt ? { checkedAt: binding.checkedAt } : {}),
    })
  }

  private async runSetup(binding: StoredReviewBinding): Promise<MediaReviewBinding> {
    const opened = await this.context(binding)
    if (!opened) throw new HttpError(422, 'MEDIA_REVIEW_UPSTREAM_UNSUPPORTED', 'This connection\'s upstream cannot review media.')
    let timer: ReturnType<typeof setTimeout> | undefined
    let result: Parameters<MediaReviewRepository['recordSetup']>[2]
    try {
      const prepared = await Promise.race([
        opened.driver.setup(opened.context),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ReviewError('transient', 'Setup timed out.')), SETUP_TIMEOUT_MS) }),
      ])
      result = { status: 'ready', spaceKey: prepared.spaceKey, state: prepared.state as Record<string, unknown> }
    } catch (error) {
      const code = error instanceof ReviewError ? error.code : 'transient'
      appLogger.warn({ error, bindingId: binding.id, upstream: binding.upstream, code }, 'Media review setup failed.')
      result = { status: 'unavailable', errorCode: code, errorDetail: failureDetailOf(error) }
    } finally {
      if (timer) clearTimeout(timer)
    }
    // Saved again while this ran: the newer settings decide, and their own setup reports them.
    const recorded = await this.repository.recordSetup(binding.id, binding.revision, result)
      ?? await this.repository.findBinding(binding.connection)
    const view = recorded ? this.view(recorded) : undefined
    if (!view) throw this.notFound()
    return view
  }

  private openSecret(driver: ReviewDriver, binding: StoredReviewBinding): unknown {
    return driver.secretSchema.parse(JSON.parse(this.secretBox.open(binding.secret!, secretAad(binding.id))))
  }

  private async requireConnection(owner: BindingOwner, connection: MediaReviewConnection): Promise<AiUpstream> {
    const expected = 'accountId' in owner ? 'account_credential' : 'platform_channel'
    const upstream = connection.type === expected ? await this.connections.upstreamOf(connection, owner) : undefined
    if (!upstream) throw this.notFound()
    return upstream
  }

  private notFound(): HttpError {
    return new HttpError(404, 'MEDIA_REVIEW_CONNECTION_NOT_FOUND', 'This connection was not found.')
  }
}
