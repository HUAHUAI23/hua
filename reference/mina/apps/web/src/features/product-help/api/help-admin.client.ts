/** The help assistant's administration API. */
import {
  AdminHelpArticleListResponseSchema, AdminHelpArticleSchema, AdminHelpFeedbackViewSchema, AdminHelpReleasesViewSchema, AdminHelpSettingsSchema,
  AdminHelpVectorViewSchema, type HelpTrial, type SaveHelpArticleRevision, type SaveHelpSettings,
  type SaveHelpVectorSettings,
} from '@mina/contracts/modules/product-help'
import { z } from 'zod'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'
import { streamHelpEvents } from './help.client'

const Item = z.object({ item: AdminHelpArticleSchema })
const admin = () => apiClient.api.admin.help

export const helpAdminKeys = {
  articles: () => ['admin', 'help', 'articles'] as const,
  releases: () => ['admin', 'help', 'releases'] as const,
  index: () => ['admin', 'help', 'index'] as const,
  feedback: (rating: 'up' | 'down') => ['admin', 'help', 'feedback', rating] as const,
  settings: () => ['admin', 'help', 'settings'] as const,
  embeddingModels: () => ['admin', 'help', 'embedding-models'] as const,
}

export const listHelpArticles = async () => (await readJson(await admin().articles.$get(), AdminHelpArticleListResponseSchema)).items
export const createHelpArticle = async (key: string) => (await readJson(await admin().articles.$post({ json: { key } }), Item)).item
export const saveHelpArticleRevision = async (articleId: string, json: SaveHelpArticleRevision) =>
  (await readJson(await admin().articles[':articleId'].revisions.$put({ param: { articleId }, json }), Item)).item
export const setHelpArticleArchived = async (articleId: string, archived: boolean) =>
  (await readJson(await admin().articles[':articleId'].archived.$put({ param: { articleId }, json: { archived } }), Item)).item

export const getHelpReleases = async () => readJson(await admin().releases.$get(), AdminHelpReleasesViewSchema)
export const publishHelpRelease = async (expectedActiveRevision: number) =>
  readJson(await admin().releases.$post({ json: { expectedActiveRevision } }), AdminHelpReleasesViewSchema)
export const activateHelpRelease = async (releaseId: string, expectedActiveRevision: number) =>
  readJson(await admin().releases[':releaseId'].activate.$post({ param: { releaseId }, json: { expectedActiveRevision } }), AdminHelpReleasesViewSchema)

export const getHelpIndex = async () => readJson(await admin().index.$get(), AdminHelpVectorViewSchema)
export const retryHelpIndex = async (releaseId: string, spaceId: string) =>
  readJson(await admin().index.retry.$post({ json: { releaseId, spaceId } }), AdminHelpVectorViewSchema)
export const getHelpFeedback = async (rating: 'up' | 'down') => readJson(await admin().feedback.$get({ query: { rating } }), AdminHelpFeedbackViewSchema)

export const getHelpSettings = async () => readJson(await admin().settings.$get(), AdminHelpSettingsSchema)
export const saveHelpSettings = async (json: SaveHelpSettings) => readJson(await admin().settings.$put({ json }), AdminHelpSettingsSchema)
export const listHelpEmbeddingModels = async () => (await readJson(await admin().vector.models.$get(), z.object({ items: z.array(z.string()) }))).items
export const saveHelpVector = async (json: SaveHelpVectorSettings) => readJson(await admin().vector.$put({ json }), AdminHelpVectorViewSchema)

/** Asks against the drafts or the active release on the administrator's own AI access; nothing is saved. */
export const trialHelp = (input: HelpTrial, signal?: AbortSignal) => streamHelpEvents('/api/admin/help/trial', input, signal)
