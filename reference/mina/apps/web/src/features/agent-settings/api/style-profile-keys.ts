import type { AssetScope } from '@mina/contracts/modules/story-assets'

/**
 * One key for one server resource. The canvas resource drawer and the studio's style stage read
 * the same `/api/agent/style-profile` row; when they cached it under separate keys, saving in one
 * left the other showing a different profile for the same project until it was remounted.
 *
 * Entries hold the unwrapped profile, or `null` when the scope has none.
 */
export const styleProfileKeys = {
  all: ['style-profile'] as const,
  scope: (scope: AssetScope) => [...styleProfileKeys.all, scope.type, scope.id] as const,
}
