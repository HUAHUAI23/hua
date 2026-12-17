/**
 * M3「一句话成片」离线验收脚本的共享类型契约。
 * 覆盖导演（director）、剧本工作台（playbook）、参考片复刻（reference）三条路线。
 */

/** 三条 M3 验收路线标识。 */
export type M3RouteId = 'director' | 'playbook' | 'reference'

/** 验收阶段分类，对应审批、改稿、插入、选版、合成、重启与常规推进。 */
export type M3PhaseKind =
  | 'setup'
  | 'approval'
  | 'chain'
  | 'revision'
  | 'insert'
  | 'generate'
  | 'versionSelect'
  | 'review'
  | 'compose'
  | 'restart'

/** 计费类别：仅真实触发外部模型调用的操作计费，本地操作恒为 0。 */
export type M3BillingCategory =
  | 'llmChain'
  | 'visionAnalysis'
  | 'imageGen'
  | 'videoGen'
  | 'compose'

/** 审批策略决策。 */
export type M3ApprovalDecision = 'approved' | 'rejected' | 'not_required'

/** 单步固定输入与状态迁移定义。 */
export interface M3RouteStep {
  readonly id: string
  readonly phase: M3PhaseKind
  readonly label: string
  readonly actor: 'person' | 'agent' | 'host'
  readonly toolOrMethod: string
  readonly idempotencyKey?: string
  readonly approval: M3ApprovalDecision
  /** 若该步会触发计费类别，声明类别与增量（被拒批或重复重启时必须为 0）。 */
  readonly billing?: {
    readonly category: M3BillingCategory
    readonly count: number
  }
  /** 该步产生的文档版本更新（文档逻辑键 -> 版本号）。 */
  readonly documentUpdates?: Readonly<Record<string, number>>
  /** 该步标记为过期的下游键列表（用于验证上游改稿后的过期传播）。 */
  readonly staleTargets?: readonly string[]
  /** 该步重新对齐后解除过期的下游键列表。 */
  readonly clearedStaleTargets?: readonly string[]
  /** 计划插入断言：声明涉及的镜头身份与是否允许自动触发生成。 */
  readonly planInsertion?: {
    readonly shotIdentities: readonly string[]
    readonly converged: boolean
    readonly preservedManualEdits: readonly string[]
    readonly autoStartedGenerations: number
  }
  /** 选版断言：镜头标识 -> 选定版本。 */
  readonly versionSelection?: Readonly<Record<string, number>>
  /** 重启对账检查点。 */
  readonly restartCheckpoint?: {
    readonly interruptedStage: string
    readonly expectedRecoveredTasks: number
    readonly expectedDeliveries: number
    readonly duplicateBillingCalls: number
    readonly unknownOutcomeFrozen: boolean
  }
  /** 合成断言（离线、免费）。 */
  readonly composeCheck?: {
    readonly clipCount: number
    readonly durationMs: number
    readonly dissolveMs: number
    readonly selectedVersions: Readonly<Record<string, number>>
  }
  /** 用户可见或模型可见的固定输入/断言片段（不得含真实密钥）。 */
  readonly payloadSample: string
}

/** 路线预期计费账本。 */
export interface M3ExpectedBillingLedger {
  readonly llmChainCalls: number
  readonly visionAnalysisCalls: number
  readonly imageGenCalls: number
  readonly videoGenCalls: number
  readonly composeCalls: 0
  readonly rejectedOrBlockedCalls: 0
  readonly restartDuplicateCalls: 0
  readonly totalBilledCalls: number
}

/** 单条 M3 路线的完整离线验收规格。 */
export interface M3RouteScenario {
  readonly id: M3RouteId
  readonly title: string
  readonly summary: string
  /** 关联的预设或工作台入口标识。 */
  readonly entryPoint: string
  /** 初始固定输入（提示词、原文或本地媒体引用）。 */
  readonly initialInput: {
    readonly prompt: string
    readonly locale: 'zh-Hans' | 'en'
    readonly assets: readonly string[]
    readonly mediaFixturePath?: string
  }
  /** 有序验收步骤。 */
  readonly steps: readonly M3RouteStep[]
  /** 全部步骤执行完毕后的最终文档版本快照。 */
  readonly expectedFinalVersions: Readonly<Record<string, number>>
  /** 最终画布节点身份列表（重编收敛后不翻倍）。 */
  readonly expectedCanvasShotIdentities: readonly string[]
  /** 最终生效的镜头选版映射。 */
  readonly expectedSelectedVersions: Readonly<Record<string, number>>
  /** 最终预期计费账本。 */
  readonly expectedBilling: M3ExpectedBillingLedger
  /** 预期合成成片时长（毫秒）；工作台路线只交接分镜，不合成，设为 null。 */
  readonly expectedComposedDurationMs: number | null
}

/** 编排器执行单条路线后产出的实际核对结果。 */
export interface M3RouteExecutionReport {
  readonly routeId: M3RouteId
  readonly executedStepIds: readonly string[]
  readonly finalDocumentVersions: Readonly<Record<string, number>>
  readonly canvasShotIdentities: readonly string[]
  readonly selectedVersions: Readonly<Record<string, number>>
  readonly remainingStaleTargets: readonly string[]
  readonly observedBilling: M3ExpectedBillingLedger
  readonly rejectedStepCount: number
  readonly restartCheckpointsVerified: number
  readonly composedDurationMs: number | null
}
