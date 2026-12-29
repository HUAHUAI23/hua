/** 外部输入中实体 id 的校验 schema：只接受小写 UUIDv7，输出品牌类型。 */

import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import {
  UUID_V7_PATTERN,
  type AssetVariantId,
  type CanvasId,
  type ConnectionId,
  type DeviceId,
  type EdgeId,
  type GenTaskId,
  type MediaObjectId,
  type NodeId,
  type OrderId,
  type ProjectId,
  type SlotItemId,
} from '@hua/ids'
import { z } from 'zod'

const uuidv7 = z.string().regex(UUID_V7_PATTERN, 'Expected a lowercase UUIDv7')

/** 画布 id。 */
export const CanvasIdSchema = uuidv7.transform(value => brandString<CanvasId>(value))
/** DOC 的文档 id，供文档引用和镜头身份共用。 */
export const DocumentIdSchema = uuidv7.transform(value => brandString<Branded<'HuaDocumentId'>>(value))
/** 资产造型 id。 */
export const AssetVariantIdSchema = uuidv7.transform(value => brandString<AssetVariantId>(value))
/** PLY 的作品标识。画布分区、计划和工作台共用此类型。 */
export type ScriptId = Branded<'HuaScriptId'>
/** 作品 id。 */
export const ScriptIdSchema = uuidv7.transform(value => brandString<ScriptId>(value))
/** 节点 id。 */
export const NodeIdSchema = uuidv7.transform(value => brandString<NodeId>(value))
/** 边 id。 */
export const EdgeIdSchema = uuidv7.transform(value => brandString<EdgeId>(value))
/** 媒体对象 id。 */
export const MediaObjectIdSchema = uuidv7.transform(value => brandString<MediaObjectId>(value))
/** 生成任务 id。 */
export const GenTaskIdSchema = uuidv7.transform(value => brandString<GenTaskId>(value))
/** 模型连接 id。 */
export const ConnectionIdSchema = uuidv7.transform(value => brandString<ConnectionId>(value))
/** 设备 id。 */
export const DeviceIdSchema = uuidv7.transform(value => brandString<DeviceId>(value))
/** 项目 id。 */
export const ProjectIdSchema = uuidv7.transform(value => brandString<ProjectId>(value))
/** 节点内媒体槽位条目 id，由 CNV 在节点内分配，同样使用 UUIDv7。 */
export const SlotItemIdSchema = uuidv7.transform(value => brandString<SlotItemId>(value))
/** 云端交易订单 id。 */
export const OrderIdSchema = uuidv7.transform(value => brandString<OrderId>(value))
