import { Avatar, AvatarFallback } from '@mina/ui/components/avatar'
import { cn } from '@mina/ui/lib/utils'

import { presenceColorForKey } from '../../../lib/presence-colors'
import { MediaAvatarImage } from '../../../components/media/MediaAvatarImage'
import { useAuth } from '../../auth/components/auth-provider'
import type { ResourceRef } from '../api/collaboration-client'

const initials = (name: string): string => {
  const trimmed = name.trim()
  if (!trimmed) {
    return '?'
  }
  const words = trimmed.split(/\s+/)
  if (words.length >= 2 && words[0] && words[1]) {
    return (words[0][0]! + words[1][0]!).toUpperCase()
  }
  return Array.from(trimmed).slice(0, 2).join('').toUpperCase()
}

/**
 * Collaborator avatar. Real uploaded avatars render when the roster includes
 * a fresh avatar version; initials remain the stable fallback.
 */
export function CollaboratorAvatar({
  userId,
  displayName,
  avatarUpdatedAt,
  className,
  resource,
}: {
  userId: string
  displayName: string
  avatarUpdatedAt?: string | undefined
  className?: string
  resource: ResourceRef
}) {
  const { contentAuthReady } = useAuth()
  const fallback = (
    <AvatarFallback className="text-xs font-semibold text-white" style={{ backgroundColor: presenceColorForKey(userId) }}>
      {initials(displayName)}
    </AvatarFallback>
  )

  return (
    <Avatar className={cn('size-7', className)}>
      {contentAuthReady && avatarUpdatedAt ? (
        <MediaAvatarImage
          alt=""
          className="aspect-square size-full rounded-full object-cover"
          draggable={false}
          fallback={fallback}
          source={{ type: 'user_avatar', avatarUpdatedAt, resourceId: resource.resourceId, resourceType: resource.resourceType, userId }}
        />
      ) : fallback}
    </Avatar>
  )
}
