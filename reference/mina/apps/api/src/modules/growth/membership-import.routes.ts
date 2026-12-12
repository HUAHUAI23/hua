import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import {
  MEMBERSHIP_IMPORT_MAX_BYTES, MembershipImportUploadSchema, MembershipImportPreviewSchema,
  MembershipImportWorkbookSchema, MembershipImportExecuteSchema, MembershipImportBatchResponseSchema,
  MembershipImportBatchParamsSchema, MembershipImportBatchListSchema, MembershipImportBatchListQuerySchema,
} from '@mina/contracts/modules/growth'

import { HttpError } from '../../lib/http/http-error'
import { apiValidator } from '../../lib/http/validation'
import { multipartBodyLimit } from '../../lib/http/upload-limits'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import { requireAuthActor } from '../accounts/auth-middleware'
import { assertAdmin } from '../accounts/authorization'
import type { MembershipImportService } from './membership-import.service'

const invalid = () => new HttpError(422, 'MEMBERSHIP_IMPORT_INVALID', { fallbackMessage: 'Upload an .xlsx workbook up to 8 MB with the required headers and at most 500 rows.', messageKey: 'api_error_membership_import_invalid' })
const uploadFile = (form: FormData): File => {
  const file = form.get('file')
  if (!(file instanceof File) || file.size > MEMBERSHIP_IMPORT_MAX_BYTES || !file.name.toLowerCase().endsWith('.xlsx')) throw invalid()
  return file
}

export const createMembershipImportRoutes = (service: MembershipImportService, accounts: AccountsService) => new Hono<{ Variables: { importActor: AuthActor } }>()
  .use('*', async (c, next) => {
    const actor = await requireAuthActor(c, accounts)
    assertAdmin(actor)
    c.set('importActor', actor)
    c.header('Cache-Control', 'private, no-store')
    await next()
  })
  .post('/inspect', multipartBodyLimit(MEMBERSHIP_IMPORT_MAX_BYTES, invalid), async c => {
    const file = uploadFile(await c.req.formData())
    return c.json(MembershipImportWorkbookSchema.parse(await service.inspect(c.var.importActor, file)))
  })
  .post('/preview', multipartBodyLimit(MEMBERSHIP_IMPORT_MAX_BYTES, invalid), async c => {
    const form = await c.req.formData()
    const file = uploadFile(form)
    const parsed = MembershipImportUploadSchema.safeParse({ tierId: form.get('tierId'), worksheet: form.get('worksheet') ?? undefined })
    if (!parsed.success) throw invalid()
    return c.json(MembershipImportPreviewSchema.parse(await service.preview(c.var.importActor, file, parsed.data.tierId, parsed.data.worksheet)))
  })
  .post('/batches', bodyLimit({ maxSize: 128 * 1024, onError: () => { throw invalid() } }), apiValidator('json', MembershipImportExecuteSchema), async c =>
    c.json(MembershipImportBatchResponseSchema.parse({ item: await service.create(c.var.importActor, c.req.valid('json')) }), 201))
  .get('/batches', apiValidator('query', MembershipImportBatchListQuerySchema), async c =>
    c.json(MembershipImportBatchListSchema.parse(await service.list(c.var.importActor, c.req.valid('query').cursor))))
  .get('/batches/:batchId', apiValidator('param', MembershipImportBatchParamsSchema), async c =>
    c.json(MembershipImportBatchResponseSchema.parse({ item: await service.get(c.var.importActor, c.req.valid('param').batchId) })))
  .post('/batches/:batchId/run', apiValidator('param', MembershipImportBatchParamsSchema), async c =>
    c.json(MembershipImportBatchResponseSchema.parse({ item: await service.run(c.var.importActor, c.req.valid('param').batchId) })))
