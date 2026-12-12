import type { ChatMessage } from '@mina/contracts/modules/chat'

import type { CompileUploadReference } from '../../compiler/compiler-types'
import { latestUserMessage } from '../runtime/messages'

/**
 * The latest user message's attachments as stable `upload_<n>` refs,
 * numbered in order of appearance — the LLM-facing identity for media
 * that is not (yet) a story asset.
 */
export const uploadReferences = (history: ChatMessage[]): CompileUploadReference[] => {
  const latest = latestUserMessage(history)
  if (!latest) {
    return []
  }
  let index = 0
  const refs: CompileUploadReference[] = []
  for (const part of latest.parts) {
    if (part.type !== 'image' && part.type !== 'file') {
      continue
    }
    index += 1
    const kind = part.type === 'image'
      ? 'image'
      : part.mimeType?.startsWith('audio/')
        ? 'audio'
        : part.mimeType?.startsWith('video/')
          ? 'video'
          : 'image'
    refs.push({
      kind,
      label: part.type === 'file' ? part.name : `upload_${index}`,
      mediaObjectId: part.mediaObjectId,
      refKey: `upload_${index}`,
    })
  }
  return refs
}
