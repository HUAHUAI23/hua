import type {
  AccountBillingOverview,
  AccountProfileResponse,
  AccountStorageOverview,
  ChangePasswordInput,
  UpdateAccountPreferencesInput,
  UpdateAccountProfileInput,
  User,
} from '@mina/contracts/modules/accounts'

import { HttpError } from '../../lib/http/http-error'
import type { ObjectStorage } from '../../lib/storage/object-storage'
import type { MediaObjectService } from '../media/media-object.service'
import {
  PLATFORM_STORAGE_PLAN_NAME,
  PLATFORM_STORAGE_QUOTA_BYTES,
  resolveStorageEntitlement,
  type StorageEntitlementReader,
} from '../storage/storage-entitlement'
import type { AuthActor } from './auth-context'
import type { AccountsRepository } from './accounts.repository'
import { assertNotImpersonated } from './authorization'
import { toAuthUser } from './accounts.service'
import { DEFAULT_AVATAR_EXTENSION, DEFAULT_AVATAR_MIME_TYPE, generateDefaultAvatarSvg } from './default-avatar'
import { hashPassword, verifyPassword } from './password'

export interface AvatarUploadInput {
  body: Uint8Array
  mimeType: string
}

export interface AccountManagementServiceConfig {
  avatarMaxBytes: number
  storageQuotaBytes: number
  storagePlanName: string
}

const DEFAULT_CONFIG: AccountManagementServiceConfig = {
  avatarMaxBytes: 2 * 1024 * 1024,
  storageQuotaBytes: PLATFORM_STORAGE_QUOTA_BYTES,
  storagePlanName: PLATFORM_STORAGE_PLAN_NAME,
}

const AVATAR_MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

export class AccountManagementService {
  constructor(
    private readonly repository: AccountsRepository,
    private readonly storage: ObjectStorage,
    private readonly mediaObjectService: MediaObjectService,
    private readonly config: AccountManagementServiceConfig = DEFAULT_CONFIG,
    /** Membership tiers' storage space; without it every account is on its own ceiling or the default. */
    private readonly readEntitlement?: StorageEntitlementReader,
  ) {}

  async getProfile(actor: AuthActor): Promise<AccountProfileResponse> {
    const user = await this.requireUser(actor.userId)
    return { user: toAuthUser(user) }
  }

  async updateProfile(actor: AuthActor, input: UpdateAccountProfileInput): Promise<AccountProfileResponse> {
    const user = await this.repository.updateUserProfile({
      displayName: input.displayName.trim(),
      updatedAt: nowIso(),
      userId: actor.userId,
    })
    return { user: toAuthUser(user) }
  }

  async updateAvatar(actor: AuthActor, input: AvatarUploadInput): Promise<AccountProfileResponse> {
    if (input.body.byteLength > this.config.avatarMaxBytes) {
      throw new HttpError(413, 'ACCOUNT_AVATAR_UPLOAD_TOO_LARGE', {
        fallbackMessage: 'Avatar upload is too large.',
        messageKey: 'api_error_account_avatar_upload_too_large',
      })
    }

    const extension = AVATAR_MIME_EXTENSIONS[input.mimeType.toLowerCase()]
    if (!extension) {
      throw new HttpError(415, 'ACCOUNT_AVATAR_TYPE_UNSUPPORTED', {
        fallbackMessage: 'Avatar image type is not supported.',
        messageKey: 'api_error_account_avatar_type_unsupported',
      })
    }

    const currentUser = await this.requireUser(actor.userId)
    const avatarId = createId('avatar')
    const stored = await this.storage.putObject({
      accountId: actor.accountId,
      body: input.body,
      contentType: input.mimeType,
      objectName: `avatars/${actor.userId}/${avatarId}.${extension}`,
      scope: 'uploads',
    })
    const timestamp = nowIso()
    const user = await this.repository.updateUserAvatar({
      avatarMimeType: input.mimeType,
      avatarStorageKey: stored.key,
      avatarUpdatedAt: timestamp,
      updatedAt: timestamp,
      userId: actor.userId,
    })

    if (currentUser.avatarStorageKey && currentUser.avatarStorageKey !== stored.key) {
      await this.storage.deleteObject({
        accountId: actor.accountId,
        key: currentUser.avatarStorageKey,
      }).catch(() => undefined)
    }

    return { user: toAuthUser(user) }
  }

  /**
   * Gives an account its starting avatar. Called once when a user registers, and a
   * no-op for anyone who already has one, so it is safe to retry or backfill.
   */
  async ensureGeneratedAvatar(input: { accountId: string; userId: string }): Promise<User> {
    const user = await this.requireUser(input.userId)
    if (user.avatarStorageKey) {
      return user
    }

    const avatarId = createId('avatar')
    const stored = await this.storage.putObject({
      accountId: input.accountId,
      body: new TextEncoder().encode(generateDefaultAvatarSvg(user.id)),
      contentType: DEFAULT_AVATAR_MIME_TYPE,
      objectName: `avatars/${user.id}/${avatarId}.${DEFAULT_AVATAR_EXTENSION}`,
      scope: 'uploads',
    })
    const timestamp = nowIso()
    return this.repository.updateUserAvatar({
      avatarMimeType: DEFAULT_AVATAR_MIME_TYPE,
      avatarStorageKey: stored.key,
      avatarUpdatedAt: timestamp,
      updatedAt: timestamp,
      userId: user.id,
    })
  }

  async changePassword(actor: AuthActor, input: ChangePasswordInput): Promise<{ success: true }> {
    assertNotImpersonated(actor)
    const credential = await this.repository.findPasswordCredentialByUserId(actor.userId)
    if (!credential || !(await verifyPassword(input.currentPassword, credential.passwordHash))) {
      throw new HttpError(401, 'ACCOUNT_CURRENT_PASSWORD_INVALID', {
        fallbackMessage: 'Current password is invalid.',
        messageKey: 'api_error_account_current_password_invalid',
      })
    }

    await this.repository.updatePasswordCredential(actor.userId, await hashPassword(input.newPassword), nowIso())
    return { success: true }
  }

  async updatePreferences(
    actor: AuthActor,
    input: UpdateAccountPreferencesInput,
  ): Promise<AccountProfileResponse> {
    const user = await this.repository.updateUserPreferences({
      preferredLocale: input.preferredLocale,
      ...(input.preferredTheme ? { preferredTheme: input.preferredTheme } : {}),
      updatedAt: nowIso(),
      userId: actor.userId,
    })
    return { user: toAuthUser(user) }
  }

  /**
   * The account's own quota when an administrator set one, otherwise its membership tier's,
   * otherwise the platform default (see storage-entitlement). Reading it here rather than at the
   * admin console is what makes a quota real: the upload guard, the storage pages and the overage
   * sweep all come through this method.
   */
  async getStorageOverviewForAccount(accountId: string): Promise<AccountStorageOverview> {
    const platform = { quotaBytes: this.config.storageQuotaBytes, planName: this.config.storagePlanName }
    const [facts, usage] = await Promise.all([
      this.readEntitlement
        ? this.readEntitlement(accountId)
        : this.repository.findAccountById(accountId).then(account => account && ({
          overrideBytes: account.storageQuotaBytes ?? null, memberTier: null, memberEndsAt: null, defaultTier: null, overQuotaSince: null,
        })),
      this.mediaObjectService.getAccountStorageUsage(accountId),
    ])
    const entitlement = facts ? resolveStorageEntitlement(facts, platform)
      : { planName: platform.planName, quotaBytes: platform.quotaBytes, quotaSource: 'platform' as const }
    return { ...entitlement, usedBytes: usage.totalBytes }
  }

  /** The quota the account would have without an administrator's ceiling: what "reset" goes back to. */
  async getStorageQuotaWithoutOverride(accountId: string): Promise<number> {
    const facts = await this.readEntitlement?.(accountId)
    if (!facts) return this.config.storageQuotaBytes
    return resolveStorageEntitlement({ ...facts, overrideBytes: null },
      { quotaBytes: this.config.storageQuotaBytes, planName: this.config.storagePlanName }).quotaBytes
  }

  /** The platform-wide quota an account falls back to when it has no override. */
  get defaultStorageQuotaBytes(): number {
    return this.config.storageQuotaBytes
  }

  getBillingOverview(): AccountBillingOverview {
    return {
      billingStatus: 'active',
      creditBalance: 0,
      currency: 'credit',
      planName: this.config.storagePlanName,
    }
  }

  async createAvatarReadUrl(
    actor: AuthActor,
    options: { expiresInSeconds?: number; responseCacheControl?: string } = {},
  ): Promise<string> {
    return this.createUserAvatarReadUrl(actor.userId, options)
  }

  async createUserAvatarReadUrl(
    userId: string,
    options: { expiresInSeconds?: number; responseCacheControl?: string } = {},
  ): Promise<string> {
    const user = await this.requireUser(userId)
    const account = await this.repository.findAccountByOwnerUserId(userId)
    if (!account) {
      throw new HttpError(404, 'ACCOUNT_AVATAR_NOT_FOUND', {
        fallbackMessage: 'Avatar not found.',
        messageKey: 'api_error_account_avatar_not_found',
      })
    }
    const avatarStorageKey = user.avatarStorageKey
    if (!avatarStorageKey) {
      throw new HttpError(404, 'ACCOUNT_AVATAR_NOT_FOUND', {
        fallbackMessage: 'Avatar not found.',
        messageKey: 'api_error_account_avatar_not_found',
      })
    }
    return this.storage.createPresignedGetUrl({
      accountId: account.id,
      expiresInSeconds: options.expiresInSeconds ?? 300,
      key: avatarStorageKey,
      ...(options.responseCacheControl ? { responseCacheControl: options.responseCacheControl } : {}),
    })
  }

  private async requireUser(userId: string): Promise<User> {
    const user = await this.repository.findUserById(userId)
    if (!user) {
      throw new HttpError(401, 'UNAUTHENTICATED', {
        fallbackMessage: 'Authentication is required.',
        messageKey: 'api_error_unauthenticated',
      })
    }
    return user
  }
}
