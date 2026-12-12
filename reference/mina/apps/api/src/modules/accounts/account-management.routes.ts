import {
  AccountAvatarUploadResponseSchema,
  AccountBillingOverviewSchema,
  AccountProfileResponseSchema,
  ChangePasswordResponseSchema,
  ChangePasswordSchema,
  UpdateAccountPreferencesSchema,
  UpdateAccountProfileSchema,
} from '@mina/contracts/modules/accounts'
import { UserAvatarContentQuerySchema } from '@mina/contracts/modules/collaboration'
import { Hono } from 'hono'

import { HttpError } from '../../lib/http/http-error'
import { getRequestClientContext } from '../../lib/http/request-client'
import { assertMultipartRequestWithinLimit, multipartBodyLimit } from '../../lib/http/upload-limits'
import {
  PRIVATE_CONTENT_CACHE_CONTROL,
  PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
  setPrivateContentRedirectHeaders,
} from '../../lib/http/private-content-redirect'
import { apiValidator } from '../../lib/http/validation'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import type { BillingService } from '../billing/billing.service'
import type { OperationGuard } from '../security/operation-guard'
import type { AccountsService } from './accounts.service'
import { requireAuthActor, requireBrowserContentAuthActor } from './auth-middleware'
import type { AccountManagementService } from './account-management.service'

const AVATAR_UPLOAD_MAX_BYTES = 2 * 1024 * 1024

const avatarUploadTooLargeError = (): HttpError =>
  new HttpError(413, 'ACCOUNT_AVATAR_UPLOAD_TOO_LARGE', {
    fallbackMessage: 'Avatar upload is too large.',
    messageKey: 'api_error_account_avatar_upload_too_large',
  })

export const createAccountManagementRoutes = (
  accountManagementService: AccountManagementService,
  accountsService: AccountsService,
  accessAuthorizer: AccessAuthorizer,
  billingService?: BillingService,
  operationGuard?: OperationGuard,
): Hono =>
  new Hono()
    .get('/me', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AccountProfileResponseSchema.parse(await accountManagementService.getProfile(actor)))
    })
    .patch('/profile', apiValidator('json', UpdateAccountProfileSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const payload = c.req.valid('json')
      return c.json(AccountProfileResponseSchema.parse(await accountManagementService.updateProfile(actor, payload)))
    })
    .post('/avatar', async (c, next) => {
      const actor = await requireAuthActor(c, accountsService)
      await operationGuard?.assertAllowed({
        accountId: actor.accountId,
        action: 'avatar_upload',
        billingModes: [],
        client: getRequestClientContext(c),
      })
      await next()
    }, multipartBodyLimit(AVATAR_UPLOAD_MAX_BYTES, avatarUploadTooLargeError), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const client = getRequestClientContext(c)
      assertMultipartRequestWithinLimit(c.req.header('content-length'), AVATAR_UPLOAD_MAX_BYTES, avatarUploadTooLargeError)
      const form = await c.req.formData()
      const file = form.get('file')
      if (!(file instanceof File)) {
        throw new HttpError(422, 'ACCOUNT_AVATAR_FILE_REQUIRED', {
          fallbackMessage: 'An avatar file is required.',
          messageKey: 'api_error_account_avatar_file_required',
        })
      }
      await operationGuard?.assertAllowed({
        accountId: actor.accountId,
        action: 'avatar_upload',
        billingModes: [],
        byteSize: file.size,
        client,
      })
      return c.json(
        AccountAvatarUploadResponseSchema.parse(
          await accountManagementService.updateAvatar(actor, {
            body: new Uint8Array(await file.arrayBuffer()),
            mimeType: file.type,
          }),
        ),
      )
    })
    .get('/avatar/content', async (c) => {
      const actor = await requireBrowserContentAuthActor(c, accountsService)
      setPrivateContentRedirectHeaders(c)
      return c.redirect(
        await accountManagementService.createAvatarReadUrl(actor, {
          expiresInSeconds: PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
          responseCacheControl: PRIVATE_CONTENT_CACHE_CONTROL,
        }),
        302,
      )
    })
    .get('/users/:userId/avatar/content', apiValidator('query', UserAvatarContentQuerySchema), async (c) => {
      const actor = await requireBrowserContentAuthActor(c, accountsService)
      const targetUserId = c.req.param('userId')
      const { resourceId, resourceType } = c.req.valid('query')
      if (resourceType === 'workflow') {
        await accessAuthorizer.resolveWorkflowAccess(actor.userId, resourceId)
        await accessAuthorizer.resolveWorkflowAccess(targetUserId, resourceId)
      } else {
        await accessAuthorizer.resolveProjectAccess(actor.userId, resourceId)
        await accessAuthorizer.resolveProjectAccess(targetUserId, resourceId)
      }
      setPrivateContentRedirectHeaders(c)
      return c.redirect(
        await accountManagementService.createUserAvatarReadUrl(targetUserId, {
          expiresInSeconds: PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
          responseCacheControl: PRIVATE_CONTENT_CACHE_CONTROL,
        }),
        302,
      )
    })
    .patch('/password', apiValidator('json', ChangePasswordSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const payload = c.req.valid('json')
      return c.json(ChangePasswordResponseSchema.parse(await accountManagementService.changePassword(actor, payload)))
    })
    .patch('/preferences', apiValidator('json', UpdateAccountPreferencesSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const payload = c.req.valid('json')
      return c.json(AccountProfileResponseSchema.parse(await accountManagementService.updatePreferences(actor, payload)))
    })
    .get('/billing', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      if (!billingService) {
        return c.json(AccountBillingOverviewSchema.parse(accountManagementService.getBillingOverview()))
      }
      const overview = await billingService.getOverview(actor.accountId)
      return c.json(AccountBillingOverviewSchema.parse({
        billingStatus: overview.billingStatus,
        creditBalance: overview.creditBalance,
        currency: overview.currency,
        planName: overview.planName,
      }))
    })
