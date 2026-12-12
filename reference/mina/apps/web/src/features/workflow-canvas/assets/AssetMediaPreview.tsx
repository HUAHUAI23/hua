import { FileImage, Film, Music2 } from 'lucide-react'
import type { ResourceKind } from '@mina/contracts/modules/tasks'

import { MediaImage } from '../../../components/media/MediaImage'
import { MediaVideo } from '../../../components/media/MediaVideo'
import { mediaObjectContentUrl } from '../../../lib/media-url'

export function AssetMediaPreview({ mediaObjectId, kind, name, controls = false }: {
  mediaObjectId: string
  kind: ResourceKind
  name: string
  controls?: boolean
}) {
  const Icon = kind === 'video' ? Film : kind === 'audio' ? Music2 : FileImage
  const fallback = <Icon aria-hidden="true" className="size-6 text-muted-foreground" />
  if (kind === 'image') {
    return <MediaImage alt={name} className="size-full min-h-0 min-w-0 object-contain" loading="lazy" draggable={false}
      fallback={fallback} source={{ type: 'media', media: { mediaObjectId, url: `mina://media/${mediaObjectId}` } }} />
  }
  if (kind === 'video') {
    return <MediaVideo aria-label={name} className="size-full min-h-0 min-w-0 object-contain" controls={controls} muted={!controls} playsInline preload="metadata"
      fallback={fallback} resource={{ id: mediaObjectId, mediaObjectId, index: 0, kind, role: 'reference_video', url: `mina://media/${mediaObjectId}` }} />
  }
  if (controls) return <audio aria-label={name} className="w-full" controls preload="metadata" src={mediaObjectContentUrl(mediaObjectId)} />
  return fallback
}
