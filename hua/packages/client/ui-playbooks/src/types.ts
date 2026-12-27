/** 作者当前打开的位置。仅供本次会话参考，工具仍按作品修订和画布权限核验。 */
import type { Position, RunId, ScriptId } from '@hua/playbooks/types'

/** 只有手改后的待审稿需要另传正文，原始候选由写作服务按运行 ID 读取。 */
export interface WritingFocus {
  readonly scriptId: ScriptId
  readonly title: string
  readonly expectedRevision: number
  readonly position: Position
  readonly stage: string
  readonly step: string
  readonly candidateRunId?: RunId
  readonly candidateText?: string
}
