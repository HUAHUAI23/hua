import type { ChatMessage } from '@mina/contracts/modules/chat'

import type { WebMessages } from '../../../../lib/i18n-messages'

/**
 * One-line label for a message in the navigation rail: the message's
 * text if it has any, otherwise a count of its attachments.
 */
export const messageRailLabel = (message: ChatMessage, m: WebMessages): string => {
  const text = message.parts
    .flatMap((part) => (part.type === 'text' || part.type === 'document' ? [part.text] : []))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text) {
    return text
  }
  const attachments = message.parts.filter((part) => part.type === 'image' || part.type === 'file').length
  if (attachments > 0) {
    return m.workflow_canvas_agent_rail_attachments({ count: attachments })
  }
  return m.workflow_canvas_agent_rail_message()
}
