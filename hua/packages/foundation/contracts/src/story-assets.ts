/** 资产内的媒体绑定，随 story_assets 一起备份。 */
import { z } from 'zod'
import { MediaObjectIdSchema } from './ids.ts'

/** 主声音排在首位，同一媒体在一个角色中只出现一次。 */
export const AssetVoicesSchema = z.array(MediaObjectIdSchema).refine(ids => new Set(ids).size === ids.length)
