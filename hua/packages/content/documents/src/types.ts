/** 编辑器可引用的文档类型，不加载 Host 服务。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { isUuidV7, type ProjectId } from '@hua/ids'
export type * from './contract.ts'

/** Host 保留的文字创作文档域。这个 ID 不登记为用户工作区。 */
export const WRITING_SCOPE = Object.freeze({
  kind: 'project', id: brandString<ProjectId>('00000000-0000-7000-8000-000000000001'),
})

/**
 * @param id - 底座会话 ID。
 * @returns 是否为作品独占的写作会话。
 */
export function isWritingSession(id: string): boolean {
  return id.startsWith('writing-') && isUuidV7(id.slice('writing-'.length))
}
