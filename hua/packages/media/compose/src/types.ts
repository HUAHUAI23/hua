import type { CanvasId, ProjectId } from '@hua/ids'

/** 当前工作台选择的项目与画布。 */
export interface ComposeScope { projectId?: ProjectId; canvasId: CanvasId; fromCanvas?: boolean }

/** 已固定媒体版本的项目清单。 */
export interface ComposeInput extends ComposeProject { draft: ComposeDraft }

/** 工作台可编辑的 EDL 输入，媒体 ID 在 Host 解析后取得品牌。 */
export interface ComposeDraft {
  version: 1
  clips: readonly {
    mediaId: string
    nodeId?: string | undefined
    title?: string | undefined
    inMs: number
    outMs: number
    audio: 'keep' | 'mute'
    dissolveMs: number
  }[]
  tracks: readonly {
    mediaId: string
    inMs: number
    outMs: number
    atMs: number
    gain: number
  }[]
  captions: readonly { startMs: number; endMs: number; text: string }[]
  output: { size: '1920x1080' | '1080x1920'; fps: 30; format: 'mp4' }
}

/** 规划或预检诊断，行号从零开始。 */
export interface ComposeIssue {
  section: 'clips' | 'tracks' | 'captions' | 'general'
  index?: number
  code: string
}

/** 工作台按操作读取规划清单、预检估算或入队回执。 */
export type ComposeReply =
  | { kind: 'planned'; draft: ComposeDraft; titles?: readonly string[]; jianyingConnected?: boolean }
  | { kind: 'validated'; durationMs: number; requiredBytes: number }
  | { kind: 'submitted'; taskId: string }
  | { kind: 'invalid'; issues: readonly ComposeIssue[] }

/** 项目内的最近任务，成功时附 MED 播放地址和建议文件名。 */
export interface ComposeProgress {
  taskId: string
  statusVersion: number
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  stage: 'check' | 'transcode' | 'join' | 'mix' | 'subtitle' | 'mux' | 'import'
  completed: number
  total: number
  errorCode?: string
  itemIndex?: number
  previewUrl?: string
  fileName?: string
}

/** 项目任务传 projectId，独立画布任务传 canvasId。 */
export interface ComposeProject { projectId?: ProjectId; canvasId?: CanvasId }

/** 客户端不能指定输出路径或媒体。 */
export interface ComposeTarget extends ComposeProject { taskId: string }

/** 系统保存对话框的结果。 */
export type ComposeSaveResult = { kind: 'saved'; fileName: string } | { kind: 'cancelled' }

/** 按已提交合成任务或当前已校验草稿导出剪辑素材包的请求。 */
export type ComposeMaterialsRequest =
  | (ComposeTarget & { canvasId?: CanvasId })
  | (ComposeInput & { canvasId?: CanvasId })

/** 手动导出剪辑素材包的保存结果。 */
export type ComposeMaterialsResult =
  | { kind: 'cancelled' }
  | { kind: 'saved'; totalItems: number; hasSubtitles: boolean; jianyingConnected: boolean }
  | { kind: 'invalid'; issues: readonly ComposeIssue[] }
