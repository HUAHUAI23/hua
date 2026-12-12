import type { ScriptAttachment, ScriptSessionMessageBody } from '@mina/contracts/modules/screenwriting'
import { attachmentTextHash, verifyAttachmentText } from '../media/attachment-text.repository'

const verifyInline = (item: ScriptAttachment) => {
  if (item.textRef && item.text !== undefined) verifyAttachmentText(item.textRef, { text: item.text, ...(item.pages === undefined ? {} : { pages: item.pages }) })
}

/** The body is held only while building model input; durable snapshots keep its identity. */
export const storedScriptAttachments = (items: ScriptAttachment[]): ScriptAttachment[] => items.map(item => {
  if (!item.textRef) return item
  verifyInline(item)
  const { text: _text, ...reference } = item
  return reference
})

/** Preserve the original request/input hash shape across the storage migration.
 * A reference is application metadata and must never enter the model prompt. */
export const inlineScriptAttachments = (items: ScriptAttachment[]): ScriptAttachment[] => items.map(item => {
  if (!item.textRef) return item
  if (item.text === undefined) throw new Error('SCRIPT_ATTACHMENT_BODY_REQUIRED')
  verifyInline(item)
  const { textRef: _reference, ...inline } = item
  return inline
})

export const storedScriptMessageBody = (body: ScriptSessionMessageBody): ScriptSessionMessageBody => body.type === 'text' && body.attachments
  ? { ...body, attachments: storedScriptAttachments(body.attachments) } : body

/** Compare old inline notes with migrated/new notes without loading the body. */
export const scriptAttachmentIdentities = (items: ScriptAttachment[]) => items.map(item => {
  const { text, textRef, ...metadata } = item
  return { ...metadata, ...(textRef ? { textHash: textRef.contentHash, characters: textRef.characters }
    : text === undefined ? {} : { textHash: attachmentTextHash(text), characters: text.length }) }
})
