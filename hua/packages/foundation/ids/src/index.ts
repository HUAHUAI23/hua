/**
 * Hua 实体 id：UUIDv7 生成、格式判断与品牌化类型。
 *
 * 所有 id 都是小写的 UUIDv7 字符串，前 48 位是生成时的 Unix 毫秒时间，因此按字符串排序约等于按创建时间排序。
 * 同一毫秒内生成的 id 之间没有顺序保证。外部输入（JSON、SQLite、IPC）转成品牌类型前，用 `@hua/contracts` 的 schema 校验。
 *
 * @module @hua/ids
 */

import { brandString, type Branded } from '@deepseek-ai/dsh-brand'

/** 画布 id。 */
export type CanvasId = Branded<'HuaCanvasId'>
/** 画布内节点 id，由 Host 的 CNV 服务分配。 */
export type NodeId = Branded<'HuaNodeId'>
/** 生图节点与故事资产共用的造型 id。 */
export type AssetVariantId = Branded<'HuaStoryAssetVariantId'>
/** 画布内边 id，由 Host 的 CNV 服务分配。 */
export type EdgeId = Branded<'HuaEdgeId'>
/** 媒体库对象 id（B2 `media_objects`）。 */
export type MediaObjectId = Branded<'HuaMediaObjectId'>
/** 生成任务 id（TSK `gen_tasks`）。 */
export type GenTaskId = Branded<'HuaGenTaskId'>
/** 模型连接 id（GEN 的 BYOK 连接）。 */
export type ConnectionId = Branded<'HuaConnectionId'>
/** 本机设备 id，用于同步字段 `origin_device_id`。 */
export type DeviceId = Branded<'HuaDeviceId'>
/** 项目 id。 */
export type ProjectId = Branded<'HuaProjectId'>
/** 画布节点媒体槽位条目 id。 */
export type SlotItemId = Branded<'HuaSlotItemId'>
/** 云端订单 id。 */
export type OrderId = Branded<'HuaOrderId'>

/** 匹配小写 UUIDv7（RFC 9562：版本位 7，变体位 10）。 */
export const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const MAX_UNIX_MS = 2 ** 48 - 1

/**
 * 生成一个 UUIDv7 字符串。
 * @param now - 嵌入的 Unix 毫秒时间，必须是 0 到 2^48-1 之间的整数；默认取当前时间。
 * @returns 小写的 UUIDv7 字符串。
 * @throws RangeError 当 `now` 不在可表示的范围内。
 */
export function uuidv7(now: number = Date.now()): string {
  if (!Number.isInteger(now) || now < 0 || now > MAX_UNIX_MS) {
    throw new RangeError('UUIDv7 timestamp must be an integer between 0 and 2^48-1 milliseconds')
  }
  const random = globalThis.crypto.getRandomValues(new Uint8Array(10))
  const bytes = new Uint8Array(16)
  bytes.set(random, 6)
  let time = now
  for (let index = 5; index >= 0; index--) {
    bytes[index] = time % 256
    time = Math.floor(time / 256)
  }
  bytes[6] = 0x70 | ((random[0] ?? 0) & 0x0f)
  bytes[8] = 0x80 | ((random[2] ?? 0) & 0x3f)
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * 判断字符串是否为小写 UUIDv7。
 * @param value - 待判断的字符串。
 * @returns 符合 {@link UUID_V7_PATTERN} 时为 true。
 */
export function isUuidV7(value: string): boolean {
  return UUID_V7_PATTERN.test(value)
}

/**
 * 读取 UUIDv7 中嵌入的 Unix 毫秒时间。
 * @param id - 小写 UUIDv7 字符串。
 * @returns 生成时的 Unix 毫秒时间。
 * @throws TypeError 当 `id` 不是 UUIDv7。
 */
export function uuidv7Timestamp(id: string): number {
  if (!isUuidV7(id)) throw new TypeError('Expected a lowercase UUIDv7')
  return Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16)
}

/** @returns 新的画布 id。 */
export const newCanvasId = (): CanvasId => brandString<CanvasId>(uuidv7())
/** @returns 新的节点 id。 */
export const newNodeId = (): NodeId => brandString<NodeId>(uuidv7())
/** @returns 新的边 id。 */
export const newEdgeId = (): EdgeId => brandString<EdgeId>(uuidv7())
/** @returns 新的媒体对象 id。 */
export const newMediaObjectId = (): MediaObjectId => brandString<MediaObjectId>(uuidv7())
/** @returns 新的生成任务 id。 */
export const newGenTaskId = (): GenTaskId => brandString<GenTaskId>(uuidv7())
/** @returns 新的模型连接 id。 */
export const newConnectionId = (): ConnectionId => brandString<ConnectionId>(uuidv7())
/** @returns 新的设备 id。 */
export const newDeviceId = (): DeviceId => brandString<DeviceId>(uuidv7())
/** @returns 新的项目 id。 */
export const newProjectId = (): ProjectId => brandString<ProjectId>(uuidv7())
/** @returns 新的媒体槽位条目 id。 */
export const newSlotItemId = (): SlotItemId => brandString<SlotItemId>(uuidv7())
/** @returns 新的云端订单 id。 */
export const newOrderId = (): OrderId => brandString<OrderId>(uuidv7())
