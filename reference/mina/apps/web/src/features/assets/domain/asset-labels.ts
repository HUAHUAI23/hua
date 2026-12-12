import type { AssetTag } from '@mina/contracts/modules/assets'
import type { WebMessages } from '../../../lib/i18n-messages'

export function assetTagLabel(tag: AssetTag, m: WebMessages): string {
  if (tag.systemKey === 'image_style') return m.assets_tag_image_style()
  if (tag.systemKey === 'video_style') return m.assets_tag_video_style()
  return tag.name
}
