/** 可序列化的单链意图。资源仅用 Host 能复核的标识与版本引用。 */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { EpisodeId, ModelKey, ShotId } from '@hua/contracts'
import type { BasisRef, DocumentId, DocumentScope, ReadDocumentOptions } from '@hua/documents'
import { uuidv7, type CanvasId, type MediaObjectId } from '@hua/ids'
import type { PromptLocale } from '@hua/prompt-packs'
import type { ManifestOptions } from '@hua/story-assets'
import type { StyleProfileId } from '@hua/style-profiles'

/** 一次已登记的运行。 */
export type ChainRunId = Branded<'HuaChainRunId'>

/** @returns 由 Host 分配的 UUIDv7。 */
export const newChainRunId = (): ChainRunId => brandString<ChainRunId>(uuidv7())

/** 项目与独立画布分别占用幂等键空间。 */
export type ChainScope = DocumentScope

/** 必读指定版本，区间按 UTF-16 计数，含起点、不含终点。 */
export type DocumentSource = BasisRef & Pick<ReadDocumentOptions, 'range'>

/** 新建标题或向同域同类型文档的已知版本追加一稿。剧本对应 script，分镜对应 storyboard。 */
export type DocumentTarget =
  | { readonly kind: 'create'; readonly title: string }
  | { readonly kind: 'save'; readonly documentId: DocumentId; readonly expectedVersion: number }

/** 读取时锁定的风格档案。 */
export interface StyleSource {
  readonly id: StyleProfileId
  readonly rev: number
}

/** 看片时间以毫秒计，按请求顺序返回每段观察。 */
export interface WatchSegment {
  readonly mediaId: MediaObjectId
  readonly fromMs: number
  readonly toMs: number
}

interface ShotModel {
  readonly model: ModelKey
  readonly params: Record<string, JsonValue>
}

interface ShotSelection {
  readonly storyboard: DocumentSource
  readonly shotIds: readonly ShotId[]
}

interface AssetContext {
  /** Host 根据筛选条件在当前域读取 AST 清单。 */
  readonly assets: ManifestOptions
  readonly style?: StyleSource
}

/** 已启用且被当前步骤引用的写作指导。 */
export interface WritingModule {
  readonly key: string
  readonly name: string
  readonly body: string
  readonly version: number
}

/** 与承接材料逐项对应的来源说明，供模型判断范围、先后和冲突。作品资料没有阶段与集号。 */
export interface WritingReference {
  readonly title: string
  readonly stageNumber?: number
  readonly stage?: string
  readonly episode?: number
}

/** 本步已采用的当前稿。只作为修改对象，不计入上游依据，版本由写入目标锁定。 */
export interface WritingRevision {
  readonly text: string
  /** 当前稿中仍保留的作者改动，按出现顺序排列。 */
  readonly authorEdits: readonly string[]
  /** 形成当前稿的以往要求，从早到晚。 */
  readonly previousRequests: readonly string[]
}

/** 停下的写作已写好的开头。本次只写后续部分，结果由两段拼成。 */
export interface WrittenOpening {
  /** 包括未换行的末行，续写时原样保留。 */
  readonly text: string
  /** 写出这段开头时的要求。 */
  readonly requests: readonly string[]
}

/** 各链所需的业务输入。审批、归属和作者由 Host 独立确定。 */
export interface ChainIntents {
  readonly screenplay: {
    readonly instruction: string
    readonly creativeNotes?: string
    readonly authorRequest?: string
    readonly step?: {
      readonly title: string
      readonly stageInstruction?: string
      readonly episode: number | null
      readonly result: string
      readonly modules: readonly WritingModule[]
      readonly mayActivate: readonly (WritingModule & { readonly activateWhen: readonly string[] })[]
      /** 整合阶段成果的末步。 */
      readonly isLast?: boolean
      readonly work?: { readonly title: string; readonly episodeCount?: number }
      /** 顺序与 continuity 一致。 */
      readonly references?: readonly WritingReference[]
      /** 与 continuity 同序。作者明确沿用采用稿时，另锁定未采用的工作稿版本。 */
      readonly referenceHeads?: readonly number[]
      readonly current?: WritingRevision
      readonly written?: WrittenOpening
    }
    readonly target: DocumentTarget
    readonly source?: DocumentSource
    readonly draft?: DocumentSource
    readonly continuity?: readonly DocumentSource[]
  }
  readonly style: (
    | { readonly description: string; readonly script?: DocumentSource }
    | { readonly description?: string; readonly script: DocumentSource }
  ) & { readonly current?: StyleSource }
  readonly assets_extract: AssetContext & { readonly script: DocumentSource }
  readonly storyboard: AssetContext & {
    /** 目标视频配置只约束可选秒数，不指定每镜时长。 */
    readonly video?: ShotModel
    readonly instruction?: string
    readonly script: DocumentSource
    readonly draft?: DocumentSource
    readonly target: DocumentTarget
  }
  readonly shots_compile: ShotSelection & AssetContext & {
    readonly canvasId: CanvasId
    readonly video: ShotModel
    readonly firstFrame?: ShotModel
    readonly script?: DocumentSource
    /** 按稳定镜号锁定人工描述。首帧为 null 时明确移除首帧。 */
    readonly edits?: readonly { readonly shotId: ShotId; readonly body?: string; readonly firstFrame?: string | null }[]
    readonly uploads?: readonly MediaObjectId[]
    /** 兼容旧请求中记录的分集归属，插入画布时忽略。 */
    readonly episodeId?: EpisodeId
  }
  readonly review: ShotSelection & {
    readonly subject: { readonly kind: 'plan' | 'watch'; readonly runId: ChainRunId }
    readonly requirements?: string
  }
  readonly watch: { readonly segments: readonly WatchSegment[]; readonly referenceText?: string }
}

/** M3 支持的七个业务键。 */
export type ChainKey = keyof ChainIntents

/** chain 决定 intent。每次有意重做均需新幂等键。 */
export type ChainRequest<K extends ChainKey = ChainKey> = {
  [C in K]: {
    readonly scope: ChainScope
    readonly idempotencyKey: string
    readonly locale: PromptLocale
    readonly chain: C
    readonly intent: ChainIntents[C]
  }
}[K]
