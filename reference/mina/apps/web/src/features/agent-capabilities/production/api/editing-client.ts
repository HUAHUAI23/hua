import { z } from 'zod'
import { EditHistorySchema, EditResponseSchema, SaveEditResponseSchema, TakePageSchema, type SaveEdit } from '@mina/contracts/modules/production/edit-protocol'
import { apiClient } from '../../../../lib/api-client'
import { readJson } from '../../../../lib/http'

const route = (id: string) => ({ param: { sessionId: id } })
const api = apiClient.api.agents.sessions[':sessionId'].production
export const editingKeys = {
  all: (id: string) => ['agents', 'workspace', id, 'production', 'editing'] as const,
  edit: (id: string) => [...editingKeys.all(id), 'edit'] as const,
  takes: (id: string, shotId?: string) => [...editingKeys.all(id), 'takes', shotId ?? 'all'] as const,
  history: (id: string) => [...editingKeys.all(id), 'history'] as const,
}
export const editingClient = {
  get: async (id: string, signal?: AbortSignal) => readJson(await api.edit.$get(route(id), signal ? { init: { signal } } : {}), EditResponseSchema),
  save: async (id: string, json: SaveEdit) => {
    const response = await api.edit.$put({ ...route(id), json })
    // A conflict is data the editor resolves, not an HTTP error to hide behind a toast.
    if (response.status === 409) return SaveEditResponseSchema.parse(await response.json())
    return readJson(response, SaveEditResponseSchema)
  },
  finalize: async (id: string, version: number, expectedHash?: string, gateId?: string) => readJson(await api.edit.finalize.$post({ ...route(id), json: { version, ...(gateId ? { gateId } : {}), ...(expectedHash ? { expectedHash } : {}) } }), EditResponseSchema),
  takes: async (id: string, input: { shotId?: string; cursor?: string }, signal?: AbortSignal) =>
    readJson(await api.takes.$get({ ...route(id), query: { limit: '40', ...input } }, signal ? { init: { signal } } : {}), TakePageSchema),
  history: async (id: string, before?: number) => readJson(await api.edit.history.$get({ ...route(id), query: { limit: '20', ...(before ? { before: String(before) } : {}) } }), EditHistorySchema),
  version: async (id: string, version: number) => readJson(await api.edit.versions[':version'].$get({ param: { sessionId: id, version: String(version) } }), EditResponseSchema),
}
export type EditSaveResult = z.infer<typeof SaveEditResponseSchema>
