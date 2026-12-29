/** 作者当前打开的位置。仅供本次会话参考，工具仍按作品修订和画布权限核验。 */
import type { MediaObjectId } from '@hua/ids'
import type { AutoWriteId, AutoWritePauseReason, Position, RunId, ScriptId, StageId } from '@hua/playbooks/types'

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
  /** 作品正在写的位置，可能不是打开的位置。 */
  readonly writing?: { readonly runId: RunId; readonly position: Position; readonly candidateRunId?: RunId }
  /** 当前位置停在半途、可以接着写的运行。 */
  readonly unfinishedRunId?: RunId
  /** 作品正在进行或停在半途的分集自动连写。 */
  readonly autoWrite?: {
    readonly autoWriteId: AutoWriteId
    readonly stageId: StageId
    readonly fromEpisode: number
    readonly toEpisode: number
    readonly state: 'running' | 'paused'
    readonly pauseReason?: AutoWritePauseReason
    readonly position: Position
  }
}

/** 当前画布和素材库中可试听的原件。原件不可用时保留名称并禁用选择。 */
export interface Soundtrack {
  mediaId: MediaObjectId
  name: string
  source: 'canvas' | 'asset'
  durationMs: number
  mimeType: string
}

/** 新上传的音频节点放在现有节点右侧。 */
export interface SoundtrackList {
  items: Soundtrack[]
  x: number
}
