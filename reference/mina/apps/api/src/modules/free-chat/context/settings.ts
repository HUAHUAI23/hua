import { DEFAULT_AUTO_COMPACTION, type AutoCompaction } from '@mina/contracts/modules/free-chat'

/** Lane → conversation → account → built-in (off); the first that is set wins. */
export const effectiveAutoCompaction = (...layers: Array<AutoCompaction | undefined | null>): AutoCompaction =>
  layers.find((layer): layer is AutoCompaction => Boolean(layer)) ?? DEFAULT_AUTO_COMPACTION
