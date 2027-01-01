/** 工作台的不可变方法、作品进度、单步授权和稿件历史。 */
import { SessionId } from '@deepseek-ai/dsh-session/types'
export { WRITING_SCOPE } from '@hua/documents/types'
import { defaultMethod } from './default-method.generated.ts'
export * from './revisions.ts'
import type { DraftChange } from './revisions.ts'
export { sameBasis } from './basis.ts'
import type { WritingReason } from '@hua/chains/types'
export { writingReasons } from '@hua/chains/types'
export { previewSections, previewStep, type PreviewSection } from './guidance.ts'
export { defaultMethod }
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import type { ChainErrorCode, ChainRequest, ChainRun, DocumentTarget, PlaybookRunId } from '@hua/chains'
import type { ScriptId as ContractScriptId } from '@hua/contracts'
import type { BasisRef, DocumentScope } from '@hua/documents'
import type { CostEstimate } from '@hua/generation'
import type { PlaybookErrorCode, PlaybookErrorDetails } from './errors.ts'

export type { PlaybookErrorCode, PlaybookErrorDetails }

/** 与 mina 剧本创作备注的长度限制一致。 */
export const MAX_CREATIVE_NOTES_LENGTH = 4000

/** 一次方法发布的快照标识。 */
export type MethodId = Branded<'HuaMethodId'>
/** 作品标识，由 `@hua/contracts` 声明。Remote 类型必须从本子路径导出，因此这里保留别名。 */
export type ScriptId = ContractScriptId

/**
 * @param id - 作品主键。
 * @returns 重启、改名和恢复归档后不变的会话 ID。
 */
export function writingSessionId(id: ScriptId): SessionId {
  return SessionId(`writing-${id}`)
}

/** 阶段改名或调序后保留的标识。 */
export type StageId = Branded<'HuaStageId'>
/** 步骤在方法内的稳定标识。 */
export type StepId = Branded<'HuaStepId'>
/** 由工作台分配，CHN 用同一标识限制应用权限。 */
export type RunId = PlaybookRunId
/** 一次授权所覆盖的报价。 */
export type QuoteId = Branded<'HuaPlaybookQuoteId'>
/** 调用方为一次有意启动分配，重试沿用。 */
export type RequestId = Branded<'HuaPlaybookRequestId'>
/** 检查点标识，独立于稿件的 DOC 版本号。 */
export type CheckpointId = Branded<'HuaCheckpointId'>
/** 一次分集连写的本机运行标识。 */
export type AutoWriteId = Branded<'HuaPlaybookAutoWriteId'>

/** 方法中的固定步骤。 */
export interface StepRef {
  readonly stageId: StageId
  readonly stepId: StepId
}

/** 全剧稿的集号为 null，逐集稿从 1 开始。 */
export interface Position extends StepRef {
  readonly episode: number | null
}

/** 工作台对已打开作品的并发写入条件。 */
export interface Edit {
  readonly scriptId: ScriptId
  readonly expectedRevision: number
}

/** 一次操作只指向一个位置。 */
export type Step = Edit & Position & {
  /** 使用已预览的采用稿，即使上游另有未采用的工作稿。 */
  readonly referenceKey?: string
  /** 按方法顺序选择受影响的检查点。本次仅估价、派发第一份，逐份决定后继续。 */
  readonly syncDrafts?: readonly CheckpointId[]
  /** 重跑时不带本步原稿。 */
  readonly fromScratch?: boolean
  /** 仅用于 amend，确认所见的上游变化，保留原稿。 */
  readonly keepChanges?: string
  /** 仅本轮发送，报价之后变更须重新估价。 */
  readonly authorRequest?: string
  /** 替换指定待审稿。带要求时按原稿修改，不带要求时从头写。 */
  readonly candidate?: { readonly runId: RunId; readonly text?: string }
  /** 保留这次停下的写作已写出的正文，从断点按本轮要求接着写。 */
  readonly continueFrom?: RunId
  /** 仅重试当前位置未写出正文的失败或中断运行。要求由 Host 从该运行读取。 */
  readonly retryFrom?: RunId
}

/** 步骤只读取显式选择的材料，逐集依赖取同集的已采纳稿。 */
export type ContextRef =
  | { readonly kind: 'source' }
  | ({ readonly kind: 'step' } & StepRef)
  /** 可额外读取后续已采纳的细纲。 */
  | { readonly kind: 'follows_delivery'; readonly stageId: StageId; readonly after?: number }
  /** 省略阶段时要求前集齐备。指定本阶段时按集号回看，指定跟随阶段时按已有成果份数回看。 */
  | { readonly kind: 'continuity'; readonly count: number; readonly stageId?: StageId }

/** 方法内按键共享的写作指导。启用条件只用于按需加载。 */
export interface MethodModule {
  readonly key: string
  readonly name: string
  readonly body: string
  readonly activateWhen: readonly string[]
  readonly isEnabled: boolean
  readonly version: number
}

/** 每步独立成稿。未声明确认方式时须人工采纳。 */
export interface StepDefinition {
  /** 只保存模型标识。省略时跟随作品。 */
  readonly model?: { readonly provider: string; readonly model: string }
  readonly id: StepId
  readonly title: string
  readonly instruction: string
  readonly scope: 'series' | 'episode'
  readonly context: readonly ContextRef[]
  readonly modules?: readonly string[]
  readonly mayActivate?: readonly string[]
  readonly checkpoint?: 'required' | 'auto_if_ready'
}

/** 本机模型目录，名称用于显示，标识用于方法引用。 */
export interface WritingModel {
  readonly provider: string
  readonly model: string
  readonly name: string
  readonly providerName: string
}

/** 首批包含准备步骤，之后从 resumeStep 逐集执行。 */
export interface EpisodicConfig {
  readonly batchSize: number
  readonly resumeStep: StepId
  readonly continuity: number
  readonly follows?: StageId
}

/** 有序步骤与可选的分集规则。 */
export interface StageDefinition {
  readonly id: StageId
  readonly title: string
  readonly instruction?: string
  readonly openingMessage?: string
  /** 末步稿件的名称，省略时沿用末步标题。 */
  readonly deliverable?: string
  readonly steps: readonly StepDefinition[]
  readonly episodic?: EpisodicConfig
}

/** 发布后修改方法须创建新快照。 */
export interface MethodDefinition {
  readonly description?: string
  readonly name: string
  readonly language: ChainRequest['locale']
  /** 版本 1 保留原步骤，版本 2 支持模块和阶段指导。 */
  readonly formatVersion: number
  readonly modules?: readonly MethodModule[]
  readonly stages: readonly StageDefinition[]
  readonly delivery: StepRef
}

/** 用内置方法创建作品时仅保留正文。用户编辑内置方法后另存并设为默认。 */
export interface PublishMethodInput extends MethodDefinition {
  readonly purpose?: 'builtin' | 'activate'
}

/** 目录项不包含写作指导，时间为 Unix 毫秒。 */
export interface MethodSummary {
  readonly description?: string
  readonly id: MethodId
  readonly scope: DocumentScope
  readonly name: string
  readonly stageCount: number
  readonly updatedAt: number
}

/** 默认方法独立于分页游标。未设置时使用内置方法。 */
export interface MethodPage extends PageOf<MethodSummary> {
  readonly defaultMethod?: MethodSummary
}

/** 包含完整阶段与模块的方法。作品绑定发布后的快照。 */
export interface MethodSnapshot extends MethodDefinition, MethodSummary {}

/** 方法库中的内置入口，作品绑定时另存带实际 ID 的快照。 */
export const BUILTIN_METHOD_ID = brandString<MethodId>('builtin')

/**
 * @param scope - 当前方法库所属的项目或画布。
 * @param language - 内置原文的语言。
 * @returns 与个人方法共用展示和导出逻辑的内置原文，不写入方法库。
 */
export function builtinSnapshot(scope: DocumentScope, language: MethodDefinition['language']): MethodSnapshot {
  const method = defaultMethod(language)
  return { ...method, id: BUILTIN_METHOD_ID, scope, stageCount: method.stages.length, updatedAt: 0 }
}

/** 作品最多支持的集数。 */
export const MAX_EPISODES = 100

/** 确认总集数后按当前顺序编号。 */
export interface EpisodeSpec {
  readonly episode: number
  readonly title: string
}

/** source 记录创作起点，估价时锁定所选原文的当前版本。 */
export interface CreateScriptInput {
  readonly title: string
  readonly methodId: MethodId
  readonly source: BasisRef
}

/** 原文与作品在同一事务中创建。同域重试须沿用同一请求标识。 */
export interface CreateFromTextInput {
  readonly title: string
  readonly methodId: MethodId
  readonly text: string
  readonly requestId: RequestId
}

/** 资料正文使用 DOC 版本。selected 仅表示当前焦点步骤的选择。 */
export interface WorkMaterial extends BasisRef {
  readonly title: string
  readonly selected: boolean
}

/** 人物身份仅在所属作品内解析，姓名和称呼均可改。 */
export type CharacterId = Branded<'HuaCharacterId'>

export type CharacterField = 'goal' | 'personality' | 'relationships' | 'address'

/** 交接和写作只携带当前设定，不含待确认差异。 */
export interface CharacterProfile {
  readonly id: CharacterId
  readonly name: string
  readonly goal: string
  readonly personality: string
  readonly relationships: string
  readonly address: string
}

/** 来源为实际采用的稿件版本与原文片段。 */
export interface CharacterEvidence extends BasisRef {
  readonly quote: string
}

export interface WorkCharacter extends CharacterProfile {
  readonly selected: boolean
  readonly edited: readonly CharacterField[]
  readonly sources: Partial<Record<CharacterField, CharacterEvidence>>
  readonly differences: readonly (CharacterEvidence & { readonly field: CharacterField; readonly proposed: string })[]
}

export interface CharacterSync extends BasisRef {
  readonly checkpointId: CheckpointId
  readonly state: 'pending' | 'failed' | 'unknown'
  /** 未整理的原因。仅 failed 允许人工重试。 */
  readonly reason?: 'model_unavailable' | 'budget_exceeded' | 'budget_unavailable' | 'not_started' | 'invalid_result' | 'chain_failed' | 'outcome_unknown'
}

export interface ScriptHandoff extends BasisRef {
  readonly characters?: readonly CharacterProfile[]
}

/** 一次只提交一个动作。删除有采纳稿的集须明确确认。 */
export type ScriptChange =
  /** 只替换本机该次停笔的正文，原文必须仍然相同。 */
  | { readonly kind: 'replaceUnfinished'; readonly position: Position; readonly runId: RunId; readonly original: string; readonly text: string }
  | { readonly kind: 'addCharacter'; readonly profile: { readonly name: string } & Partial<Record<CharacterField, string>> }
  | { readonly kind: 'editCharacter'; readonly id: CharacterId; readonly patch: Partial<Record<CharacterField | 'name', string>> }
  | { readonly kind: 'mergeCharacters'; readonly keep: CharacterId; readonly remove: CharacterId }
  | { readonly kind: 'deleteCharacter'; readonly id: CharacterId }
  | { readonly kind: 'selectCharacters'; readonly position: Position; readonly ids: readonly CharacterId[] }
  | { readonly kind: 'retryCharacters'; readonly checkpointId: CheckpointId }
  | { readonly kind: 'setCreativeNotes'; readonly text: string }
  | { readonly kind: 'addMaterial'; readonly title: string; readonly text: string; readonly fileName?: string }
  | { readonly kind: 'replaceMaterial'; readonly target: BasisRef; readonly text: string; readonly fileName?: string }
  | { readonly kind: 'renameMaterial'; readonly documentId: BasisRef['documentId']; readonly title: string }
  | { readonly kind: 'removeMaterial'; readonly documentId: BasisRef['documentId'] }
  | { readonly kind: 'selectMaterials'; readonly position: Position; readonly documentIds: readonly BasisRef['documentId'][] }
  | { readonly kind: 'rename'; readonly title: string }
  | { readonly kind: 'archive' }
  | { readonly kind: 'unarchive' }
  /** 初次确认只允许在首个分集阶段前。减少总集数须确认删除尾部各集。 */
  | { readonly kind: 'setEpisodeCount'; readonly count: number; readonly confirmed: boolean }
  | { readonly kind: 'addEpisode'; readonly title: string }
  | { readonly kind: 'renameEpisode'; readonly episode: number; readonly title: string }
  | { readonly kind: 'deleteEpisode'; readonly episode: number; readonly confirmed: boolean }

/** 完成数只计仍然有效的采纳稿。 */
export interface Progress {
  readonly completed: number
  readonly total: number
}

/** 作品修订从 1 开始，独立于 DOC 的版本。 */
export interface ScriptSummary {
  readonly id: ScriptId
  readonly scope: DocumentScope
  readonly title: string
  readonly methodId: MethodId
  readonly revision: number
  readonly progress: Progress
  readonly excerpt: string
  /** 未确认或方法不分集时为 null。 */
  readonly episodeCount: number | null
  readonly archived: boolean
  readonly updatedAt: number
}

/** 按更新时间降序，同毫秒按 ID 码元降序，不重复上一页末项。 */
export interface Page {
  readonly limit?: number
  readonly before?: Pick<MethodSummary | ScriptSummary, 'updatedAt' | 'id'>
}

/** 到末页时省略 next。 */
export interface PageOf<T> {
  readonly items: readonly T[]
  readonly next?: Page
}

/** 原文和作品资料无上游位置，其余材料指向使用时的确切检查点。 */
export type Material = BasisRef & (
  | { readonly position: null }
  | {
    readonly position: Position
    readonly checkpointId: CheckpointId
    readonly pendingVersion?: number | undefined
    /** 估价到采纳期间用于检测上游变化。 */
    readonly upstreamKey?: string | undefined
    /** 同步时逐份核对过的间接依据。移除的资料和删除的集记为 null。 */
    readonly reviewed?: readonly { readonly documentId: BasisRef['documentId']; readonly version: number | null }[] | undefined
  }
)

/** 费用上限、版本和写入目标均受请求摘要约束。 */
export interface Quote {
  /** 实际计价与派发模型，fallback 表示指定模型未在本机配置。 */
  readonly route?: { readonly provider: string; readonly model: string; readonly mode: 'step' | 'work' | 'fallback' }
  readonly id: QuoteId
  readonly step: Step
  readonly checkpoint?: StepDefinition['checkpoint']
  readonly requestDigest: string
  readonly ceiling: CostEstimate
  readonly materials: readonly Material[]
  readonly target: DocumentTarget
}

/** unknown 仍占用活动名额，只允许核对。 */
export type RunState = 'queued' | 'running' | 'awaiting_checkpoint' | 'applying' | 'adopted' | 'rejected'
  | 'failed' | 'cancelled' | 'interrupted' | 'unknown'

/** 写作此刻在做什么。waiting 为请求已发出、尚无输出，repairing 为按检查结果修正。 */
export type WritingPhase = 'reading' | 'waiting' | 'thinking' | 'writing' | 'checking' | 'repairing'

/** 正在写的运行的即时进度，不落库。 */
export interface RunProgress {
  readonly phase: WritingPhase
  readonly characters: number
  /** 此刻停止能否从当前正文继续。 */
  readonly continuable: boolean
  /** 改写停下后恢复的待审稿，续写时一并指定。 */
  readonly candidateRunId?: RunId
}

/** 保留前 offset 个字符，其后换为 append。 */
export interface TextPatch {
  readonly offset: number
  readonly append: string
}

/** 写作过程的一帧。时长由 Host 计算，客户端时钟不准时仍正确。 */
export type WritingFrame =
  /** 当前没有在写，结果以作品视图为准。 */
  | { readonly kind: 'idle' }
  | {
    readonly kind: 'writing'
    readonly runId: RunId
    readonly position: Position
    readonly phase: WritingPhase
    readonly elapsedMs: number
    /** 距上次收到模型输出的时长。 */
    readonly idleMs: number
    /** 仅在一次运行的首帧提供。 */
    readonly materials?: readonly Material[]
    readonly text: TextPatch
    readonly thinking: TextPatch
  }

/** 停止、失败或未通过检查时已写出的正文，不是候选稿。 */
export interface UnfinishedWriting {
  readonly runId: RunId
  readonly state: Extract<RunState, 'failed' | 'cancelled' | 'interrupted' | 'unknown'>
  readonly text: string
  /** 可以保留这段正文接着写。 */
  readonly continuable: boolean
}

/** 候选正文由有权访问的调用方从 CHN 查询。 */
export interface RunView {
  readonly id: RunId
  readonly scriptId: ScriptId
  readonly position: Position
  readonly requestId: RequestId
  readonly quoteId: QuoteId
  readonly state: RunState
  readonly chainRunId?: ChainRun['id']
  readonly jobId?: ChainRun['jobId']
  readonly usage?: CostEstimate
  readonly errorCode?: PlaybookErrorCode
  readonly chainErrorCode?: ChainErrorCode
  /** 失败时可向作者说明的受控原因。 */
  readonly reason?: WritingReason
  /** 仅在写作期间提供。 */
  readonly progress?: RunProgress
}

/** 采纳关联本机回执，备份恢复后可无 runId。手改只确认已存在的 DOC 版本。 */
export type Checkpoint = BasisRef & {
  readonly id: CheckpointId
  readonly seq: number
  readonly position: Position
  readonly parentId: CheckpointId | null
  /** 已删集的检查点保留版本与标识，不再提供可导航的位置。 */
  readonly inputs: readonly (Material | (BasisRef & {
    readonly position: null
    readonly checkpointId: CheckpointId
    readonly deletedEpisode: true
  }))[]
} & (
  | { readonly kind: 'adopt'; readonly runId?: RunId }
  | { readonly kind: 'amend'; readonly keptChanges?: string }
  | { readonly kind: 'reopen'; readonly mode: 'continue' | 'redo'; readonly sourceId: CheckpointId }
)

/** 整部作品的已确认稿件目录，按方法展开顺序分组，每组新版本在前。 */
export interface ScriptHistory {
  readonly scope: DocumentScope
  readonly revision: number
  readonly groups: readonly {
    readonly position: Position
    readonly documentId: BasisRef['documentId']
    readonly records: readonly {
      readonly id: CheckpointId
      readonly version: number
      readonly kind: 'adopt' | 'amend' | 'continue' | 'redo'
    }[]
  }[]
}

/** 选择同一作品、同一位置上的历史结果。 */
export interface ReopenTarget extends Edit {
  readonly position: Position
  readonly checkpointId: CheckpointId
  readonly mode: 'continue' | 'redo'
}

/** 预览列出当前稿件版本，包括尚未确认为检查点的手改。 */
export interface ReopenManuscript extends BasisRef {
  readonly position: Position
  readonly stepTitle: string
  readonly title: string
}

/** 仅当预览时的作品、检查点和稿件仍一致，才能确认。 */
export interface ReopenPreview {
  readonly fingerprint: string
  readonly target: ReopenManuscript
  readonly sourceVersion: number
  readonly affected: readonly ReopenManuscript[]
  readonly resume: Position
  readonly staleInputs: boolean
}


/** 读时发现的稿件或依据变化，无法取得当前版本时为 null。 */
export interface BasisChange extends BasisRef {
  readonly position: Position | null
  readonly currentVersion: number | null
  /** 已删集的依据使旧稿过期，但不阻止按当前集目录重写。 */
  readonly deletedEpisode?: true
  readonly removedMaterial?: true
}

/** 可从焦点位置发起的操作。 */
export type PlaybookAction = 'estimate' | 'cancel' | 'reconcile' | 'adopt' | 'reject' | 'amend' | 'handoff'

/** 从 1 开始编号，首尾集均在批次内。 */
export interface EpisodeBatch {
  readonly index: number
  readonly from: number
  readonly to: number
}

/** edited 表示稿件已手改但未确认，redo 表示依据变化后需要重写，waiting 表示前置稿件未完成。 */
export type StepState = 'done' | 'edited' | 'redo' | 'ready' | 'waiting'

/** 一个位置的采纳进度，不含运行状态。 */
export interface StepProgress {
  readonly position: Position
  readonly state: StepState
}

/** batch 标记首个未完成位置所属批次。全剧阶段或阶段已完成时为 null。 */
export interface StageProgress extends Progress {
  readonly stageId: StageId
  readonly batch: EpisodeBatch | null
  /** 阶段内还没有可写或已写的位置。 */
  readonly locked: boolean
  /** 任一集的稿件需要重写。 */
  readonly redo: boolean
  /** 首个未完成的位置，阶段完成时为末个位置。 */
  readonly resume: Position
  /** 所选分集的各步骤。所选位置不分集时取 resume 所在的集。 */
  readonly steps: readonly StepProgress[]
  /** 分集阶段按当前集号顺序排列的每集聚合状态，全剧阶段省略。 */
  readonly episodes?: readonly StepState[]
}

/** 分集连写暂停在某个步骤的原因。 */
export type AutoWritePauseReason =
  | 'checkpoint'
  | 'missing_input'
  | 'budget_exceeded'
  | 'failed'
  | 'interrupted'
  | 'outcome_unknown'

/** 发起或继续指定分集阶段连写的请求。 */
export interface AutoWriteRequest extends Edit {
  readonly stageId: StageId
  readonly toEpisode: number
}

const currencySymbols = new Map([['CNY', '¥'], ['USD', '$'], ['EUR', '€']])

/**
 * @param estimate - 单一币种的非负上限。
 * @returns 向上取整到分的金额，以及是否需要使用「不足」文案。
 */
export function autoWriteAmount({ currency, amount }: CostEstimate) {
  const symbol = currencySymbols.get(currency) ?? currency + ' '
  const small = amount > 0 && amount < 0.01
  const cost = symbol + (small ? '0.01' : amount.toLocaleString('en-US', {
    minimumFractionDigits: 2, maximumFractionDigits: 2, roundingMode: 'ceil',
  }))
  return { cost, small }
}

/** 连写开始前锁定的集数范围、步骤次数与汇总费用上限。 */
export interface AutoWriteQuote {
  readonly id: QuoteId
  readonly request: AutoWriteRequest
  readonly fromEpisode: number
  readonly toEpisode: number
  /** 范围内包含待写步骤的集数。 */
  readonly episodeCount: number
  /** 范围内预计依次执行的单步生成次数。 */
  readonly stepCount: number
  /** 首个待执行步骤的冻结报价。 */
  readonly firstStep: Quote
  /** 首个计价币种的汇总上限和全范围指标。全部缺价时 currency 为 UNPRICED。多币种须逐项核对 ceilings。 */
  readonly ceiling: CostEstimate
  /** 按计价币种分别汇总的上限，供多模型跨币种预算核对。 */
  readonly ceilings?: readonly CostEstimate[]
  readonly requestDigest: string
}

/** 作品当前正在进行或已暂停的分集连写状态。 */
export interface AutoWriteView {
  readonly id: AutoWriteId
  readonly scriptId: ScriptId
  readonly stageId: StageId
  readonly fromEpisode: number
  readonly toEpisode: number
  readonly state: 'running' | 'paused'
  /** 当前正在写或停下的步骤位置。 */
  readonly position: Position
  readonly completedSteps: number
  readonly totalSteps: number
  /** 本次连写已完成整集采用且仍在目录中的显示集号。 */
  readonly writtenEpisodes: readonly number[]
  /** 当前步骤的运行。失败暂停时保留，用于核对同一次调用。 */
  readonly currentRunId?: RunId
  /** 该次运行停下的原因和安全的下一步。 */
  readonly reason?: WritingReason
  readonly pauseReason?: AutoWritePauseReason
  /** 缺前置稿时指向最早缺少的位置。 */
  readonly missing?: Position
  readonly errorCode?: PlaybookErrorCode
  readonly chainErrorCode?: ChainErrorCode
}

/** 所选位置采纳后，同一阶段内的下一个位置。 */
export interface FollowingStep {
  readonly position: Position
  /** 最早缺少的前置稿，须先写它。 */
  readonly missing: Position | null
  /** 待写或需重写，且可以立即发起写作。已完成或有未确认手改时为假。 */
  readonly writable: boolean
}

/** 接受整份、放弃、恢复旧候选，或只接受批量更新对照中从 1 开始的指定修改。 */
export type DraftDecision = 'adopt' | 'reject' | { readonly restore: RunId } | { readonly acceptChanges: readonly number[] }

/** 已采用稿件与上游变化。按检查点选择，避免集号变化或同名稿件误选。 */
export interface AffectedDraft extends BasisRef {
  readonly checkpointId: CheckpointId
  readonly position: Position
  readonly title: string
  readonly changes: readonly (BasisChange & { readonly title: string })[]
  /** 稿件有未采用的手改、缺少依据或需先完成前置步骤。 */
  readonly blocked: boolean
}

/** 作品及所选位置的独立快照，历史按检查点序号升序。 */
export interface ScriptView extends ScriptSummary {
  /** 整部作品后续写作的长期要求，空值省略。 */
  readonly creativeNotes?: string
  readonly characters?: readonly WorkCharacter[]
  /** 所有分集的受影响稿件，按方法顺序排列。 */
  readonly affectedDrafts?: readonly AffectedDraft[]
  /** 最近一批仍待处理的检查点。失败、取消和等待确认时包含当前份。 */
  readonly pendingSync?: readonly CheckpointId[]
  /** 请求逐处对照时返回，仅限焦点位置正在待审的更新建议。 */
  readonly suggestions?: readonly DraftChange[]
  readonly characterSync?: readonly CharacterSync[]
  readonly supplements?: readonly WorkMaterial[]
  readonly method: MethodSnapshot
  readonly source: BasisRef
  /** 仅在当前位置可以进入首个分集阶段时提供。首阶段即分集的作品先以首步、空集号定位，不能运行。 */
  readonly suggestedEpisodeCount?: number
  readonly episodes: readonly EpisodeSpec[]
  /** 与 episodes 同序，记录永久集键，显示集号从 1 连续编号。 */
  readonly episodeKeys: readonly number[]
  readonly stages: readonly StageProgress[]
  readonly focus: Position
  /** 阶段末为 `null`。 */
  readonly following: FollowingStep | null
  readonly checkpoints: readonly Checkpoint[]
  /** 前序步骤及前集各阶段交付稿的最后采用版本，包含已手改或需重写的位置。 */
  readonly previousDrafts: readonly (BasisRef & { readonly position: Position })[]
  /** 交付步骤仍有效的已采纳版本，按集号排列，不分集时集号为 null。 */
  readonly finalDrafts: readonly (BasisRef & { readonly episode: number | null })[]
  /** 按生成顺序记录各步已写好的稿件，集键不随删集改变。只有提交了手改候选才另存底稿。 */
  readonly writingHistory?: readonly {
    readonly chainRunId: ChainRun['id']
    readonly stageId: StageId
    readonly stepId: StepId
    readonly episodeKey: number | null
    readonly base?: BasisRef | { readonly chainRunId: ChainRun['id']; readonly text?: string }
  }[]
  /** 当前位置被替换的候选，按生成时间倒序。正文由对应的链保留。 */
  readonly candidateVersions?: readonly { readonly runId: RunId; readonly chainRunId: ChainRun['id']; readonly revision: number }[]
  readonly activeRun: RunView | null
  /** 当前正在进行或已暂停的分集连写，完成或停止后省略。 */
  readonly autoWrite?: AutoWriteView
  /** 当前位置最近停下的运行，包括未写出正文的失败。 */
  readonly stoppedRun?: { readonly runId: RunId; readonly state: UnfinishedWriting['state']; readonly reason?: WritingReason }
  /** 当前位置最近一次写作没有完成时保留的正文。 */
  readonly unfinished?: UnfinishedWriting
  readonly waiting: readonly Position[]
  /** 估价、核对候选或另存手改稿时的原文、勾选资料和上游采用稿。输入不可用时省略。 */
  readonly references?: readonly (Material & { readonly title: string })[]
  readonly referenceKey?: string
  /** 当前候选或断点已经确认过这组参考，可直接沿用。 */
  readonly referencesConfirmed?: boolean
  /** 可保持原稿时提供，绑定本次看到的全部变化。 */
  readonly keepChanges?: string
  readonly changes: readonly BasisChange[]
  readonly actions: readonly PlaybookAction[]
}

/** 方法或作品提交后的失效通知。 */
export interface PlaybookChanged {
  readonly scope: DocumentScope
  readonly methodId: MethodId
  readonly scriptId?: ScriptId
  readonly revision?: number
  readonly position?: Position
}

/** 按键找回链运行 ID 时即使状态不变也发送一次，接收方回查运行。 */
export type PlaybookRunEvent = Pick<RunView, 'scriptId' | 'position' | 'state' | 'chainRunId' | 'errorCode'>
  & { readonly runId: RunId }

/** 每个新提交的检查点只通知一次。 */
export interface PlaybookCheckpointEvent extends BasisRef {
  readonly scriptId: ScriptId
  readonly revision: number
  readonly position: Position
  readonly seq: number
}

/** 作品及其已提交的并发修订号，用于重连比对与按修订补读。 */
export interface PlaybookRevisionCursor {
  readonly scriptId: ScriptId
  readonly revision: number
}

/** 客户端订阅或断线重订时携带的作用域与游标，省略 scope 时由 Host 解析绑定作用域。 */
export interface PlaybookWatchRequest {
  readonly scope?: DocumentScope
  readonly scriptId?: ScriptId
  readonly sinceSequence?: number
  readonly epoch?: string
  readonly replayFloor?: number
  readonly knownRevisions?: readonly PlaybookRevisionCursor[]
}

/** 订阅流下发基线重置帧的原因。 */
export type PlaybookResetReason = 'initial' | 'epoch_changed' | 'cursor_expired' | 'revision_mismatch'

/** 重连、缓冲淘汰或修订落后时下发的流基线，不含稿件正文。 */
export interface PlaybookResetFrame {
  readonly kind: 'reset'
  readonly scope: DocumentScope
  readonly epoch: string
  readonly sequence: number
  readonly replayFloor: number
  readonly reason: PlaybookResetReason
  readonly staleScripts: readonly PlaybookRevisionCursor[]
}

/** 作用域内方法或作品提交后的失效帧。 */
export interface PlaybookChangedFrame {
  readonly kind: 'changed'
  readonly sequence: number
  readonly epoch: string
  readonly event: PlaybookChanged
}

/** 作用域内单步运行状态变更的失效帧。 */
export interface PlaybookRunFrame {
  readonly kind: 'run'
  readonly sequence: number
  readonly epoch: string
  readonly event: PlaybookRunEvent
}

/** 作用域内新检查点提交的失效帧。 */
export interface PlaybookCheckpointFrame {
  readonly kind: 'checkpoint'
  readonly sequence: number
  readonly epoch: string
  readonly event: PlaybookCheckpointEvent
}

/** PlaybooksController 向客户端转发的作用域失效帧，不推送文档正文。 */
export type PlaybookWatchFrame =
  | PlaybookResetFrame
  | PlaybookChangedFrame
  | PlaybookRunFrame
  | PlaybookCheckpointFrame

/**
 * @param method - 已授权的方法或内置方法。
 * @returns 可直接重新导入的 JSON，保留旧版交付位置。
 */
export function exportMethod(method: MethodDefinition): string {
  const { name, description, language, formatVersion, stages, modules, delivery } = method
  return JSON.stringify({ format: 'hua.script-playbook.v1', definition: { name, description, language, formatVersion, stages, modules, delivery } }, null, 2)
}

/** 最终交付步骤或各阶段末步的已采用稿件。 */
export interface WorkExportOptions {
  readonly format: 'txt' | 'md'
  readonly range: 'final' | 'all'
}

/** 正文和提醒取自同一次读取，确认后保存这份内容。 */
export interface WorkExport {
  readonly content: string
  readonly warnings: readonly {
    readonly title: string
    readonly reason: 'missing' | 'pending' | 'stale'
  }[]
}
