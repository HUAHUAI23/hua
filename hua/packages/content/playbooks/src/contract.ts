/** Host 向工作台、工具和事实摘要提供的同步服务。 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { BasisRef, DocumentScope } from '@hua/documents'
import type {
  DraftDecision, AutoWriteId, AutoWriteQuote, AutoWriteRequest, AutoWriteView,
  ScriptHandoff, WritingModel, WorkExport, WorkExportOptions,
  CreateFromTextInput, CreateScriptInput, ScriptChange, Edit, PublishMethodInput, MethodId, MethodSnapshot, MethodPage, Page, PageOf,
  PlaybookChanged, PlaybookCheckpointEvent, PlaybookRunEvent, Position, Quote, QuoteId, RequestId, RunId,
  ReopenPreview, ReopenTarget, RunView, ScriptHistory, ScriptId, ScriptSummary, ScriptView, Step, WritingFrame,
} from './types.ts'

export type { PlaybookChanged, PlaybookCheckpointEvent, PlaybookRunEvent }

/** 每次访问均检查 Host 授权，越域和不存在统一报 HUA_PLY_NOT_FOUND。 */
export interface Playbooks {
  /**
   * @param id - 未归档的作品。
   * @returns 桌面 Host 已打开的作品会话，供工作台保留。
   */
  ensureSession?(id: ScriptId): Promise<SessionId>
  /** 只列出已注册且可枚举的对话模型。 */
  listModels?(scope: DocumentScope): Promise<readonly WritingModel[]>
  /** 动态模型路由在同步校验写作材料之前读取模型能力。 */
  prepareModel?(scope: DocumentScope, step: Position & Pick<Step, 'scriptId'>): Promise<void>
  /**
   * 派发前重读作品资料，已登记的请求仍由运行记录处理。
   * @param id - 目标作品。
   * @param kind - 单步或连写请求。
   * @param requestId - 同一请求重试时沿用的标识。
   * @returns 资料与报价快照一致时完成，变化或无法读取时拒绝派发。
   */
  verifyWritingInputs?(id: ScriptId, kind: 'step' | 'auto', requestId: RequestId): Promise<void>
  /**
   * @param scope - 文字创作域。
   * @param page - 可选的分页条件。
   * @returns 域内已发布的方法摘要。
   */
  listMethods(scope: DocumentScope, page?: Page): MethodPage
  /**
   * @param id - 发布时分配的标识。
   * @returns 只读方法快照。
   */
  method(id: MethodId): MethodSnapshot
  /**
   * @param scope - 方法所属域。
   * @param definition - 方法正文与可选用途。内置原文不进个人目录，编辑后另存可同时设为默认。
   * @returns 通过校验的新快照，已有作品继续引用原方法。
   */
  publish(scope: DocumentScope, definition: PublishMethodInput): MethodSnapshot
  /** 复制为独立方法。
   * @param scope - 文字创作域。
   * @param id - 当前库中的方法标识。
   * @param name - 新名称。
   * @returns 新发布的方法。
   */
  copyMethod(scope: DocumentScope, id: MethodId, name: string): MethodSnapshot
  /** 换名后旧作品仍使用原方法。
   * @param scope - 文字创作域。
   * @param id - 当前库中的方法标识。
   * @param name - 新名称。
   * @returns 新发布的方法。
   */
  renameMethod(scope: DocumentScope, id: MethodId, name: string): MethodSnapshot
  /** 从库中移除，保留旧作品。
   * @param scope - 文字创作域。
   * @param id - 当前库中的方法标识。
   */
  deleteMethod(scope: DocumentScope, id: MethodId): void
  /** 设置新建作品的默认方法，传 null 恢复内置方法。
   * @param scope - 文字创作域。
   * @param id - 当前库中的方法标识。
   */
  setDefaultMethod(scope: DocumentScope, id: MethodId | null): void
  /**
   * @param scope - 作品、方法和原文的共同作用域。
   * @param input - 非空标题、方法和当前原文，集数到首个分集阶段前再确认。
   * @returns 修订 1 的作品。
   */
  create(scope: DocumentScope, input: CreateScriptInput): ScriptView
  /**
   * @param scope - 已授权作用域。
   * @param input - 含请求标识的原文与作品。
   * @param author - 由 Host 入口确定的原文作者。
   * @returns 新建或重放的作品。
   */
  createFromText(scope: DocumentScope, input: CreateFromTextInput, author: 'person' | 'agent'): ScriptView
  /**
   * @param edit - 作品与预期修订。
   * @param change - 作品、资料、未完成正文或集目录操作。未完成正文按运行和原文核对，不增加作品修订。附件由入口先接收。
   * @param author - 入口绑定的资料作者，默认为本人。
   * @returns 更新后的作品。
   */
  update(edit: Edit, change: ScriptChange, author?: 'person' | 'agent'): ScriptView
  /**
   * @param edit - 作品与预期修订。保留 DOC 和画布内容。
   */
  remove(edit: Edit): void
  /**
   * @param scope - 作品所属域。
   * @param page - 可选的分页条件。
   * @returns 域内作品及进度。
   */
  list(scope: DocumentScope, page?: Page): PageOf<ScriptSummary>
  /**
   * @param id - 作品标识。
   * @param suggestions - 仅在需要审阅更新建议时计算逐处对照。
   * @param focus - 省略时定位活动运行或下一步。
   * @returns 含所选位置的历史、依据变化及操作的视图。
   */
  read(id: ScriptId, focus?: Position, suggestions?: boolean): ScriptView
  /**
   * @param id - 作品标识。
   * @returns 全部位置的检查点摘要，不含正文和依据。
   */
  history(id: ScriptId): ScriptHistory
  /**
   * @param step - 已就绪的单个位置及作品修订。
   * @returns 锁定输入、目标和费用上限的报价。不会启动 job。
   */
  estimate(step: Step): Quote
  /**
   * @param step - 报价覆盖的位置和作品修订。
   * @param quoteId - 已经 Host 授权的报价。
   * @param requestId - 同作品同键同参返回原运行，异参冲突。
   * @returns 已登记的单步运行。仅新运行可能计费。
   */
  run(step: Step, quoteId: QuoteId, requestId: RequestId): RunView
  /**
   * 正文、思考和进度只在 Host 内存中，不写入会话日志。停下时已写出的正文由 `ScriptView.unfinished` 提供。
   * @param id - 作品标识。
   * @param signal - 取消订阅。
   * @returns 首帧为当前全文，之后只含新增部分。先后各次写作共用一个订阅，不在写时为 idle。
   */
  watchWriting(id: ScriptId, signal: AbortSignal): AsyncIterable<WritingFrame>
  /**
   * @param runId - 需停止的工作台运行。
   * @returns 请求停止后的状态，保留 CHN 已有终态。
   */
  cancel(runId: RunId): RunView
  /**
   * @param runId - 已登记的工作台运行。
   * @returns 核对后的状态。仅自动确认步骤首次取得无诊断的成功候选时可采纳，不重新派发。
   */
  reconcile(runId: RunId): RunView
  /**
   * @param edit - 当前作品与预期修订。
   * @param runId - 本作品的待审运行。
   * @param action - 仅 PLY 可通过 PlaybookChains 应用，拒绝、取回同修订的历史候选均不写文档。
   * @returns 处理后的作品。同决定重放不追加检查点，反向决定冲突。
   */
  decide(edit: Edit, runId: RunId, action: DraftDecision): ScriptView
  /**
   * @param step - 绑定稿件的位置与作品修订。
   * @param draft - 已手改或恢复的 DOC 当前版本。
   * @returns 确认后的作品，同一有效版本不重复追加。
   * @throws PlaybookError 读取稿件失败时保留 details.causeCode，不追加检查点。
   */
  amend(step: Step, draft: BasisRef): ScriptView
  /**
   * @param target - 所选历史检查点与继续或重做方式。
   * @returns 将切换的稿件和沿实际引用受影响的后续步骤。
   */
  previewReopen(target: ReopenTarget): ReopenPreview
  /**
   * @param target - 已预览的操作。
   * @param fingerprint - 作者确认的预览摘要。
   * @param author - 操作来源。
   * @returns 追加历史版本和检查点后的写作位置。
   */
  reopen(target: ReopenTarget, fingerprint: string, author: 'person' | 'agent'): ScriptView
  /**
   * @param id - 作品标识。
   * @param options - 文件格式与阶段范围。
   * @returns 已采用稿件及导出前需确认的问题。
   */
  exportWork(id: ScriptId, options: WorkExportOptions): WorkExport
  /** 动态模型路由在同步估算分集连写之前读取范围内各步骤的模型能力。 */
  prepareAutoWrite?(scope: DocumentScope, request: AutoWriteRequest): Promise<void>
  /**
   * @param request - 分集阶段、终点集号及预期作品修订。
   * @returns 锁定连写范围、步骤数与总费用上限的报价，不会启动 job。
   */
  estimateAutoWrite(request: AutoWriteRequest): AutoWriteQuote
  /**
   * @param request - 报价覆盖的分集阶段、终点集号和作品修订。
   * @param quoteId - 已经 Host 授权的连写报价。
   * @param requestId - 同作品同键同参返回原连写，异参冲突。
   * @returns 已启动的分集连写状态。
   */
  startAutoWrite(request: AutoWriteRequest, quoteId: QuoteId, requestId: RequestId): AutoWriteView
  /**
   * @param id - 需停止连写的作品标识。
   * @param autoWriteId - 发出停止请求时看到的连写标识。
   * @returns 停止连写并取消在途单步运行后的作品视图，已采用各集保留。
   */
  stopAutoWrite(id: ScriptId, autoWriteId: AutoWriteId): ScriptView
  /**
   * @param id - 已登记的分集连写标识。
   * @param cancel - 为真时停止该连写并取消在途运行。
   * @returns 核对或停止后的连写快照及终态标记。
   */
  reconcileAutoWrite?(id: AutoWriteId, cancel?: boolean): AutoWriteView & { readonly terminal?: 'completed' | 'cancelled' }
  /**
   * @param id - 作品标识。
   * @param episode - 分集编号或全剧的 null。
   * @returns 有效交付稿的确切版本与作品人物设定副本，缺失或过期时报告阻塞位置。
   */
  handoff(id: ScriptId, episode: number | null): ScriptHandoff
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 文字创作，Host 私有的链应用凭据不会暴露给消费者。 */
    playbooks: Playbooks
  }

  interface Events {
    /** 方法发布、作品创建、修订或资料替换已提交。替换资料只递增文档版本，通知带作品 ID 并省略作品修订。
     * @mode emit
     * @param event - 需刷新的域和记录。
     */
    'hua/playbooks/changed'(event: PlaybookChanged): void
    /** 单步运行已登记、状态已变更或已找回链运行 ID。
     * @mode emit
     * @param event - 运行标识与已提交状态。
     */
    'hua/playbooks/run'(event: PlaybookRunEvent): void
    /** 采纳或手改产生新检查点。
     * @mode emit
     * @param event - 位置、序号与文档版本。
     */
    'hua/playbooks/checkpoint'(event: PlaybookCheckpointEvent): void
  }
}
