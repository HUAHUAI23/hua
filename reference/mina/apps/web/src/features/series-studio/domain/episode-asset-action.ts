import type { MinaLocale } from '@mina/i18n'
import type { StageActionInput } from '../hooks/use-stage-action'
import { extractAssetsPrompt } from './stage-prompts'

/** Both workbench entry points authorize extraction and reference planning. */
export const createEpisodeAssetExtractionAction = (episodeId: string, locale: MinaLocale): StageActionInput => ({
  chainKey: 'assets.extract',
  documentTarget: { docType: 'episode_script', episodeId },
  runIntent: { mode: 'extract_episode_assets' },
  text: extractAssetsPrompt(locale),
})
