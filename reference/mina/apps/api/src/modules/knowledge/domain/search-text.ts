import { searchTokens } from '../../../lib/text/search-tokens'

/** Stable multilingual lexical tokenizer. CJK bigrams avoid treating a whole
 * Chinese paragraph as one word. Version is fixed by each index build. */
export const KNOWLEDGE_TOKENIZER_VERSION = 'unicode-bigrams-v1'
export const KNOWLEDGE_PROJECTION_VERSION = 'stage-projection-v1'
export const knowledgeSearchTokens = searchTokens
export const knowledgeTokenBound = (text: string) => new TextEncoder().encode(text).byteLength
