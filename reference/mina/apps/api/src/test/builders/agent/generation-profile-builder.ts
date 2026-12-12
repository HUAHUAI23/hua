import {
  getDefaultGenerationProfile,
  type ImageGenerationDefaults,
  type VideoGenerationDefaults,
} from '@mina/contracts/modules/agent/generation-profile'

import type { UpsertGenerationProfileRecordInput } from '../../../modules/agent/repositories/generation-profiles.repository'

const timestamp = '2026-01-01T00:00:00.000Z'

export const buildUpsertGenerationProfileInput = (
  patch: Partial<UpsertGenerationProfileRecordInput> = {},
): UpsertGenerationProfileRecordInput => {
  const defaults = getDefaultGenerationProfile()
  return {
    accountId: patch.accountId ?? 'account_test',
    id: patch.id ?? 'generation_profile_1',
    imageDefaults: patch.imageDefaults ?? defaults.imageDefaults as ImageGenerationDefaults,
    timestamp: patch.timestamp ?? timestamp,
    videoDefaults: patch.videoDefaults ?? defaults.videoDefaults as VideoGenerationDefaults,
  }
}
