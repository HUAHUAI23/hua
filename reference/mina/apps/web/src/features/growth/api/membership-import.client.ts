import { MembershipImportPreviewSchema, MembershipImportWorkbookSchema, MembershipImportBatchResponseSchema, MembershipImportBatchListSchema, type MembershipImportExecute } from '@mina/contracts/modules/growth'
import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const endpoint = apiClient.api.admin.growth['membership-import']
export const inspectMembershipWorkbook = async (file: File) => readJson(await endpoint.inspect.$post({ form: { file } }), MembershipImportWorkbookSchema)
export const previewMembershipImport = async (file: File, tierId: string, worksheet: string) => readJson(await endpoint.preview.$post({ form: { file, tierId, worksheet } }), MembershipImportPreviewSchema)
export const createMembershipImport = async (input: MembershipImportExecute) => (await readJson(await endpoint.batches.$post({ json: input }), MembershipImportBatchResponseSchema)).item
export const runMembershipImport = async (batchId: string) => (await readJson(await endpoint.batches[':batchId'].run.$post({ param: { batchId } }), MembershipImportBatchResponseSchema)).item
export const getMembershipImport = async (batchId: string, signal?: AbortSignal) => (await readJson(await endpoint.batches[':batchId'].$get({ param: { batchId } }, signal ? { init: { signal } } : {}), MembershipImportBatchResponseSchema)).item
export const listMembershipImports = async (cursor?: string, signal?: AbortSignal) => readJson(await endpoint.batches.$get({ query: { ...(cursor ? { cursor } : {}) } }, signal ? { init: { signal } } : {}), MembershipImportBatchListSchema)
