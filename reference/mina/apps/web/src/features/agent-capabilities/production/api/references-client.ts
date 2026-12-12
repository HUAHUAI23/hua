import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { EpisodeReferenceSchema, type ReferenceBreakdown } from '@mina/contracts/modules/reference-video'
import { z } from 'zod'

import { apiClient } from '../../../../lib/api-client'
import { readJson } from '../../../../lib/http'

const ResponseSchema = z.object({ item: EpisodeReferenceSchema })
export const referenceKeys = { one: (id: string) => ['agents', 'production', 'reference', id] as const }

/**
 * The full reference (the breakdown with every shot) for its panel. Read again whenever the
 * workspace facts show a new version or a change of status.
 */
export const useReference = (id: string | undefined, revision: string) => useQuery({
  enabled: Boolean(id), queryKey: [...referenceKeys.one(id ?? ''), revision],
  queryFn: async ({ signal }) => (await readJson(await apiClient.api.references[':referenceId'].$get({ param: { referenceId: id! } }, { init: { signal } }), ResponseSchema)).item,
})

export const useSaveBreakdown = (id: string) => {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: { expectedVersion: number; breakdown: ReferenceBreakdown }) =>
      (await readJson(await apiClient.api.references[':referenceId'].breakdown.$put({ param: { referenceId: id }, json: input }), ResponseSchema)).item,
    onSuccess: () => client.invalidateQueries({ queryKey: referenceKeys.one(id) }),
  })
}
