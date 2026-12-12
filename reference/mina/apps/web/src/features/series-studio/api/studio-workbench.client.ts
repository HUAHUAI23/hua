import { z } from 'zod'
import { StudioOverviewSchema, StudioOperationSchema, StudioNumberingRepairSchema, StudioSplitConfirmationPreviewSchema, type CreateStudioOperation } from '@mina/contracts/modules/series/studio'
import { ChatMessageResponseSchema } from '@mina/contracts/modules/chat'
import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'
const project = apiClient.api.projects[':projectId'].studio
export const getStudioOverview = async (projectId: string, signal?: AbortSignal) =>
  (await readJson(await project.$get({ param: { projectId } }, signal ? { init: { signal } } : undefined), z.object({ item: StudioOverviewSchema }))).item
export const createStudioOperation = async (projectId: string, input: CreateStudioOperation) =>
  (await readJson(await project.operations.$post({ param: { projectId }, json: input }), z.object({ item: StudioOperationSchema }))).item
export const updateStudioOperation = async (projectId: string, operationId: string, action: 'pause' | 'resume' | 'retry' | 'cancel') =>
  (await readJson(await project.operations[':operationId'].$patch({ param: { projectId, operationId }, json: { action } }), z.object({ item: StudioOperationSchema }))).item
export const getNumberingRepair = async (projectId: string) =>
  (await readJson(await project['numbering-repair'].$get({ param: { projectId } }), z.object({ item: StudioNumberingRepairSchema }))).item
export const applyNumberingRepair = async (projectId: string, fingerprint: string, acknowledgeExistingEpisodeRenumbering: boolean) =>
  (await readJson(await project['numbering-repair'].$post({ param: { projectId }, json: { fingerprint, acknowledgeExistingEpisodeRenumbering } }), z.object({ item: StudioNumberingRepairSchema }))).item
export const cancelStudioRun = async (threadId: string, messageId: string) =>
  readJson(await apiClient.api.chat.threads[':threadId'].messages[':messageId'].cancel.$post({ param: { threadId, messageId } }), ChatMessageResponseSchema)

export const getSplitConfirmation = async (projectId: string, batchId: string) =>
  (await readJson(await project.batches[':batchId'].confirmation.$get({ param: { projectId, batchId } }), z.object({ item: StudioSplitConfirmationPreviewSchema }))).item
export const confirmSplit = async (projectId: string, batchId: string, expectedVersion: number, fingerprint: string) =>
  (await readJson(await project.batches[':batchId'].confirmation.$post({ param: { projectId, batchId }, json: { expectedVersion, fingerprint } }), z.object({ item: StudioOverviewSchema }))).item
