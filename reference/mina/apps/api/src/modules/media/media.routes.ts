import {
  CompletePresignedMediaUploadSchema,
  CreateMediaObjectPurposeSchema,
  CreateMediaObjectRetentionInputSchema,
  CreatePresignedMediaUploadSchema,
  GetMediaObjectResponseSchema,
  MediaObjectKindSchema,
  MediaObjectResponseSchema,
  type MediaObjectKind,
  type MediaObjectPurpose,
  type MediaObjectRetention,
} from '@mina/contracts/modules/media/media-object'
import { z } from 'zod'
import { Hono } from 'hono'

import { apiEnv } from '../../config/env'
import { HttpError } from '../../lib/http/http-error'
import { getRequestClientContext } from '../../lib/http/request-client'
import {
  assertMultipartRequestWithinLimit,
  mediaUploadTooLargeError,
  multipartBodyLimit,
} from '../../lib/http/upload-limits'
import {
  PRIVATE_CONTENT_CACHE_CONTROL,
  PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
  setPrivateContentRedirectHeaders,
} from '../../lib/http/private-content-redirect'
import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor, requireBrowserContentAuthActor } from '../accounts/auth-middleware'
import { assertCanManagePublicResource } from '../accounts/authorization'
import type { AccountsService } from '../accounts/accounts.service'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import type { CollaborationResourceAccess } from '../collaboration/resource-access'
import type { OperationGuard } from '../security/operation-guard'
import type { MediaObject } from './media-object'
import { mediaObjectKindFromMimeType } from './media-type'
import type { MediaObjectService } from './media-object.service'

const MediaObjectParamsSchema = z.object({
  id: z.string().min(1),
})

const formValue = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const headerValue = (value: string | undefined): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const parsePurpose = (value: string | undefined): MediaObjectPurpose =>
  CreateMediaObjectPurposeSchema.parse(value ?? 'workflow_slot')

const parseRetention = (value: string | undefined): MediaObjectRetention =>
  CreateMediaObjectRetentionInputSchema.parse(value ?? 'project_scoped')

const assertUploadKindPurposeAllowed = (kind: MediaObjectKind, purpose: MediaObjectPurpose): void => {
  // A market cover is an image the cover editor exported; nothing else may carry the purpose.
  if ((kind === 'file' && purpose !== 'chat_attachment') || (purpose === 'market_cover' && kind !== 'image')) {
    throw new HttpError(415, 'MEDIA_TYPE_UNSUPPORTED', {
      fallbackMessage: 'Media MIME type is not supported.',
      messageKey: 'api_error_media_type_unsupported',
    })
  }
}

const uploadTooLargeError = (): HttpError => mediaUploadTooLargeError()

export const createMediaRoutes = (
  mediaObjectService: MediaObjectService,
  accountsService: AccountsService,
  accessAuthorizer: AccessAuthorizer,
  collaborationResourceAccess: CollaborationResourceAccess,
  operationGuard?: OperationGuard,
): Hono =>
  new Hono()
    .get('/media-upload-policy', async (c) => {
      await requireAuthActor(c, accountsService)
      return c.json({ maxBytes: apiEnv.mediaUploadMaxBytes, videoMaxBytes: Math.max(apiEnv.mediaUploadMaxBytes, apiEnv.referenceVideoMaxBytes) })
    })
    .post('/media-objects', async (c, next) => {
      const actor = await requireAuthActor(c, accountsService)
      const client = getRequestClientContext(c)
      const preflightWorkflowId = headerValue(c.req.header('X-Mina-Workflow-Id'))
      const preflightAccountId = preflightWorkflowId
        ? (await accessAuthorizer.requireWorkflowRole(actor.userId, preflightWorkflowId, 'editor')).ownerAccountId
        : actor.accountId
      await operationGuard?.assertActorAndBillingAllowed({
        action: 'media_upload',
        actorAccountId: actor.accountId,
        billableAccountId: preflightAccountId,
        billingModes: [],
        client,
      })
      assertMultipartRequestWithinLimit(c.req.header('content-length'), apiEnv.mediaUploadMaxBytes, uploadTooLargeError)
      await next()
    }, multipartBodyLimit(apiEnv.mediaUploadMaxBytes, uploadTooLargeError), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const client = getRequestClientContext(c)
      const preflightWorkflowId = headerValue(c.req.header('X-Mina-Workflow-Id'))
      const preflightAccountId = preflightWorkflowId
        ? (await accessAuthorizer.requireWorkflowRole(actor.userId, preflightWorkflowId, 'editor')).ownerAccountId
        : actor.accountId
      const form = await c.req.formData()
      const file = form.get('file')
      if (!(file instanceof File)) {
        throw new HttpError(422, 'MEDIA_FILE_REQUIRED', {
          fallbackMessage: 'A file field is required.',
          messageKey: 'api_error_media_file_required',
        })
      }
      if (file.size > apiEnv.mediaUploadMaxBytes) {
        throw new HttpError(413, 'MEDIA_UPLOAD_TOO_LARGE', {
          fallbackMessage: 'Media upload is too large.',
          messageKey: 'api_error_media_upload_too_large',
        })
      }

      const purpose = parsePurpose(formValue(form.get('purpose')))
      if (purpose === 'public_library') {
        assertCanManagePublicResource(actor)
      }
      const declaredKind = MediaObjectKindSchema.optional().parse(formValue(form.get('kind')))
      const kind = declaredKind ?? mediaObjectKindFromMimeType(file.type)
      if (!kind) {
        throw new HttpError(415, 'MEDIA_TYPE_UNSUPPORTED', {
          fallbackMessage: 'Media MIME type is not supported.',
          messageKey: 'api_error_media_type_unsupported',
        })
      }
      assertUploadKindPurposeAllowed(kind, purpose)

      // Uploads made inside a shared canvas are owned by the workflow owner
      // account (so every collaborator can see them and storage stays under the
      // owner), with the uploading user recorded for attribution. Editor access
      // is required. Uploads outside a workflow stay under the uploader's account.
      const workflowId = formValue(form.get('workflowId'))
      if (workflowId !== preflightWorkflowId) {
        throw new HttpError(400, 'VALIDATION_FAILED', {
          fallbackMessage: 'Upload workflow preflight does not match the submitted form.',
          messageKey: 'api_error_validation_failed',
        })
      }
      const accountId = workflowId
        ? preflightAccountId
        : actor.accountId

      await operationGuard?.assertActorAndBillingAllowed({
        action: 'media_upload',
        actorAccountId: actor.accountId,
        billableAccountId: accountId,
        billingModes: [],
        byteSize: file.size,
        client,
      })

      const mediaObject = await mediaObjectService.createFromBuffer({
        accountId,
        createdByUserId: actor.userId,
        body: new Uint8Array(await file.arrayBuffer()),
        kind,
        ...(file.type ? { mimeType: file.type } : {}),
        origin: 'user_upload',
        purpose,
        retention: parseRetention(formValue(form.get('retention'))),
        ...(workflowId ? { workflowId } : {}),
      })
      return c.json(MediaObjectResponseSchema.parse({ item: mediaObject }), 201)
    })
    .get('/media-objects/:id', apiValidator('param', MediaObjectParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const resolveMediaReadAccount = (mediaObject: MediaObject) =>
        collaborationResourceAccess.resolveMediaReadAccount(actor, mediaObject)
      return c.json(GetMediaObjectResponseSchema.parse({
        item: await mediaObjectService.getMediaObjectForViewer(
          { actorAccountId: actor.accountId, mediaObjectId: id },
          resolveMediaReadAccount,
        ),
      }))
    })
    .get('/media-objects/:id/content', apiValidator('param', MediaObjectParamsSchema), async (c) => {
      const actor = await requireBrowserContentAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const resolveMediaReadAccount = (mediaObject: MediaObject) =>
        collaborationResourceAccess.resolveMediaReadAccount(actor, mediaObject)
      setPrivateContentRedirectHeaders(c)
      return c.redirect(
        await mediaObjectService.createReadUrlForViewer(
          {
            actorAccountId: actor.accountId,
            mediaObjectId: id,
            options: {
              expiresInSeconds: PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
              responseCacheControl: PRIVATE_CONTENT_CACHE_CONTROL,
            },
          },
          resolveMediaReadAccount,
        ),
        302,
      )
    })
    .post(
      '/media-objects/presigned-upload',
      apiValidator('json', CreatePresignedMediaUploadSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const payload = c.req.valid('json')
        await operationGuard?.assertAllowed({
          accountId: actor.accountId,
          action: 'presigned_media_upload',
          billingModes: [],
          byteSize: payload.byteSize,
          client: getRequestClientContext(c),
        })
        if (payload.purpose === 'public_library') {
          assertCanManagePublicResource(actor)
        }
        assertUploadKindPurposeAllowed(payload.kind, payload.purpose)
        // A video goes straight to storage and may be as large as a reference video; anything else keeps the upload ceiling.
        if (payload.byteSize > (payload.kind === 'video' ? Math.max(apiEnv.mediaUploadMaxBytes, apiEnv.referenceVideoMaxBytes) : apiEnv.mediaUploadMaxBytes)) throw uploadTooLargeError()
        const result = await mediaObjectService.createPresignedUpload({
          accountId: actor.accountId,
          byteSize: payload.byteSize,
          ...(payload.checksumSha256 ? { checksumSha256: payload.checksumSha256 } : {}),
          kind: payload.kind,
          mimeType: payload.mimeType,
          purpose: payload.purpose,
          retention: payload.retention,
        })
        return c.json(
          {
            item: result.mediaObject,
            uploadUrl: result.upload.url,
            storageKey: result.upload.key,
            expiresAt: result.upload.expiresAt,
          },
          201,
        )
      },
    )
    .post(
      '/media-objects/:id/complete-upload',
      apiValidator('param', MediaObjectParamsSchema),
      apiValidator('json', CompletePresignedMediaUploadSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const payload = c.req.valid('json')
        const mediaObject = await mediaObjectService.completePresignedUpload({
          accountId: actor.accountId,
          mediaObjectId: id,
          storageKey: payload.storageKey,
        })
        return c.json(MediaObjectResponseSchema.parse({ item: mediaObject }))
      },
    )
