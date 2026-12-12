import { isPromptDetailsVisible, type PromptSource } from '@mina/contracts/modules/market'
/** Restricted content stays restricted even when the creative pack is personal. */
export function traceVisibility(record: { promptSource?: PromptSource | undefined; visibility?: 'user' | 'platform_restricted' | undefined; knowledgeContextSnapshotId?: string | undefined }): 'user' | 'platform_restricted' {
  return isPromptDetailsVisible(record.promptSource) && record.visibility !== 'platform_restricted' && !record.knowledgeContextSnapshotId ? 'user' : 'platform_restricted'
}
