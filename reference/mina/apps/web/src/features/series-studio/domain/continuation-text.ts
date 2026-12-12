import type { StoryboardUnreadContinuation } from '@mina/contracts/modules/series/storyboard-protocol'

import type { WebMessages } from '../../../lib/i18n-messages'

/** Why a storyboard's continuation line is read as a cut (docs/design/agent-plaza/39), said the same in the workbench and the agent. */
export const unreadContinuationText = (m: WebMessages, unread: StoryboardUnreadContinuation): string =>
  unread.reason === 'no_shot_id' ? m.shot_continuation_unread_no_shot_id({ written: unread.written })
    : unread.reason === 'itself' ? m.shot_continuation_unread_itself({ written: unread.written })
      : unread.reason === 'missing' ? m.shot_continuation_unread_missing({ written: unread.written })
        : m.shot_continuation_unread_later({ written: unread.written })
