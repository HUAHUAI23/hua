import type { FreeChatPack } from '@mina/contracts/modules/free-chat'

import type { WebMessages } from '../../../lib/i18n-messages'

/** The account's first group has no stored name; it reads as the default group in any language. */
export const packName = (pack: Pick<FreeChatPack, 'name'> & Partial<Pick<FreeChatPack, 'source'>>, m: Pick<WebMessages, 'free_chat_group_default' | 'free_chat_system_pack'>): string =>
  pack.name || (pack.source === 'system' ? m.free_chat_system_pack() : m.free_chat_group_default())
