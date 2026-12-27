/** 资产内的媒体绑定，随 story_assets 一起备份。 */
import { z } from 'zod'
import { MediaObjectIdSchema } from './ids.ts'

/** 主声音排在首位，同一媒体在一个角色中只出现一次。 */
export const AssetVoicesSchema = z.array(MediaObjectIdSchema).refine(ids => new Set(ids).size === ids.length)

/** 视频原件由媒体库持有，封面通过同一 ID 的 poster 派生。 */
export const AssetVideosSchema = z.array(z.strictObject({
  mediaId: MediaObjectIdSchema,
  durationMs: z.int().nonnegative(),
  mime: z.enum(['video/mp4', 'video/webm']),
  bytes: z.int().nonnegative(),
  poster: z.literal('poster'),
})).refine(items => new Set(items.map(item => item.mediaId)).size === items.length)

/** 已验证的预览片段，不进入生成槽位。 */
export type AssetVideo = Readonly<z.output<typeof AssetVideosSchema>[number]>
