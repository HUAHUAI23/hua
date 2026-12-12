/** A catalogue as the API serves it: the built-in models, by official id. */
import { languageModelSeeds } from '../apps/api/src/modules/language-models/language-model-seeds'

export const languageModelCatalog = (updatedAt = '2026-10-12T00:00:00.000Z') => languageModelSeeds.map((seed, index) => ({
  relayNames: {}, defaultFor: [], enabled: true, ...seed, origin: 'builtin', position: (index + 1) * 10, updatedAt,
}))
