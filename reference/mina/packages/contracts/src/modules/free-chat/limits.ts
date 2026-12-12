/** Resource bounds of free chat, shared by the API and the web app (docs/design/free-chat/05). */
export const FREE_CHAT_LIMITS = {
  packsPerAccount: 50,
  presetsPerPack: 50,
  packNameChars: 80,
  presetNameChars: 60,
  presetSummaryChars: 120,
  systemPromptChars: 200_000,
  lanesPerConversation: 64,
  laneNameChars: 60,
  outputsPerConversation: 500,
  outputNameChars: 60,
  outputChars: 200_000,
  refsPerMessage: 10,
  messageVersions: 10,
  outputRevisions: 50,
  seedRanges: 200,
  compactionInputTurns: 2_000,
  compactionInputChars: 2_000_000,
  compactionCheckpoints: 20,
  compactionFocusChars: 500,
  pinnedConversations: 20,
  projectsPerAccount: 200,
  projectNameChars: 80,
  recentTurnsMax: 200,
} as const

/** The rolling auto-compaction thresholds a user may choose. */
export const AUTO_COMPACTION_BOUNDS = { minAfterTurns: 4, maxAfterTurns: 200 } as const

/** Upper bound of a summary per detail level, in tokens. */
export const COMPACTION_DETAIL_TOKENS = { brief: 2_000, standard: 4_000, detailed: 8_000 } as const
/** Share of the compressed source a summary aims for per detail level. */
export const COMPACTION_DETAIL_RATIO = { brief: 0.05, standard: 0.1, detailed: 0.2 } as const
