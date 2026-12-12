import type { StoryboardParseError } from '@mina/contracts/modules/series/storyboard-protocol'

import type { WebMessages } from '../../../lib/i18n-messages'

/**
 * What is wrong with a storyboard, said the way the author can act on it.
 *
 * The parser's own messages name the grammar it failed against; they are for
 * the chain that repairs the text. A person looking at their episode needs the
 * line and the edit, so every code the parser can emit is spelled out here and
 * anything unrecognised falls back to the parser's sentence rather than to
 * silence.
 */
export const storyboardIssueText = (error: StoryboardParseError, m: WebMessages): string => {
  const line = error.line
  if (error.code === 'invalid_duration') return m.series_studio_storyboard_issue_invalid_duration({ line })
  if (error.code === 'unknown_header') return m.series_studio_storyboard_issue_unknown_header({ line })
  if (error.code === 'malformed_header') return m.series_studio_storyboard_issue_malformed_header({ line })
  if (error.code === 'missing_delimiter') return m.series_studio_storyboard_issue_missing_delimiter({ line })
  if (error.code === 'duplicate_shot_id') return m.series_studio_storyboard_issue_duplicate_shot_id({ line })
  if (error.code === 'invalid_shot_header') return m.series_studio_storyboard_issue_invalid_shot_header({ line })
  if (error.code === 'missing_shot_header') return m.series_studio_storyboard_issue_missing_shot_header()
  if (error.code === 'unanchored_shot_header') return m.series_studio_storyboard_issue_unanchored_shot_header({ line })
  return error.message
}
