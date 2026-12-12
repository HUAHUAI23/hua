import type { ReactNode } from 'react'
import type { CommunityChannelKind } from '@mina/contracts/modules/community'

import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'

const corners = [
  'top-[3%] left-[3%] border-t-2 border-l-2 rounded-tl-sm',
  'top-[3%] right-[3%] border-t-2 border-r-2 rounded-tr-sm',
  'bottom-[3%] left-[3%] border-b-2 border-l-2 rounded-bl-sm',
  'bottom-[3%] right-[3%] border-b-2 border-r-2 rounded-br-sm',
]

/**
 * The ground a code sits on: white with a quiet border in both themes, so a phone can always read
 * it. Visitors, the administrator's page and the cut preview all show the code on this same tile.
 * `framed` adds a viewfinder's corner marks — the page's one nod to the camera — on the visitor page.
 */
export function CommunityQrTile({ children, className, framed = false }: { children: ReactNode; className?: string; framed?: boolean }) {
  return <div className={cn('relative aspect-square overflow-hidden rounded-md border border-border bg-qr-surface', framed ? 'p-[9%]' : 'p-[6%]', className)}>
    {framed ? corners.map(corner => <span key={corner} aria-hidden="true" className={cn('absolute size-[11%] border-qr-ink opacity-25', corner)} />) : null}
    <div className="relative size-full overflow-hidden">{children}</div>
  </div>
}

export const channelLabel = (m: WebMessages, kind: CommunityChannelKind): string =>
  kind === 'wechat_group' ? m.community_channel_wechat_group() : m.community_channel_douyin()
