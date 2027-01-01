/** 文字创作的 Host Remote 控制器：解析连接作者与作用域，转发按域隔离的失效通知流。 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService, remoteErrorOf, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { BasisRef, DocumentScope } from '@hua/documents'
import { uuidv7 } from '@hua/ids'
import { admitMaterialAttachment } from './material-attachment.ts'
import type { Playbooks } from './contract.ts'
import { previewMethodImport } from './transfer.ts'
import { PlaybookError, type PlaybookErrorCode } from './errors.ts'
import { PlaybookEventStream } from './event-stream.ts'
import {
  PERSON_INITIATOR,
  runWithPlaybookRemoteContext,
  type PlaybookRemoteContext,
  type ResolvedPlaybookAccess,
} from './remote-context.ts'
import type {
  DraftDecision, AutoWriteId, AutoWriteQuote, AutoWriteRequest, AutoWriteView,
  ScriptHandoff, WritingModel, WorkExport, WorkExportOptions,
  CreateFromTextInput, CreateScriptInput, ScriptChange, Edit, MethodDefinition, PublishMethodInput, MethodId, MethodSnapshot, MethodPage, Page, PageOf,
  PlaybookChanged, PlaybookChangedFrame, PlaybookCheckpointEvent, PlaybookCheckpointFrame, PlaybookResetFrame,
  PlaybookResetReason, PlaybookRevisionCursor, PlaybookRunEvent, PlaybookRunFrame, PlaybookWatchFrame,
  PlaybookWatchRequest, ReopenPreview, ReopenTarget, Position, Quote, QuoteId, RequestId, RunId, RunView, ScriptHistory, ScriptId, ScriptSummary, ScriptView, Step, WritingFrame,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 经由 Typert Gateway 暴露给桌面端 UI 的文字创作 Remote 控制器。 */
    playbooksRemote: PlaybooksController
  }
}

/** 订阅流的内存缓冲容量与背压参数。 */
export interface PlaybooksControllerStreamOptions {
  readonly maxBufferedEvents?: number
  readonly pageSize?: number
  readonly coalesceMs?: number
  readonly maxQueueSize?: number
}

/** 构造 PlaybooksController 时的可选依赖与权限解析器。 */
export interface PlaybooksControllerOptions {
  /** 可选：显式绑定的底层工作台服务；省略时使用 `ctx.playbooks`。 */
  readonly service?: Playbooks
  /** 可选：从已连接的 Peer 解析 Host 绑定作用域、域权限与报价审批检查。 */
  readonly resolveContext?: (peer: PeerScope) => ResolvedPlaybookAccess | undefined
  /** 可选：附加的同步上下文包装器。 */
  readonly runWithContext?: <T>(context: PlaybookRemoteContext, fn: () => T) => T
  /** 可选：订阅流缓冲、分页和背压配置。 */
  readonly stream?: PlaybooksControllerStreamOptions
}

type BufferedWatchFrame = PlaybookChangedFrame | PlaybookRunFrame | PlaybookCheckpointFrame

interface ScopeLogEntry {
  readonly sequence: number
  readonly scriptId?: ScriptId
  readonly revision?: number
  readonly frame: BufferedWatchFrame
}

interface ScopeLog {
  sequence: number
  replayFloor: number
  readonly entries: ScopeLogEntry[]
  readonly listeners: Set<(sequence: number) => void>
}

const DEFAULT_MAX_BUFFERED_EVENTS = 256
const DEFAULT_STREAM_PAGE_SIZE = 50
const DEFAULT_STREAM_COALESCE_MS = 20
const DEFAULT_MAX_QUEUE_SIZE = 64
const LIST_PAGE_LIMIT = 100

function scopeKey(scope: DocumentScope): string {
  return `${scope.kind}:${scope.id}`
}

function sameScope(left: DocumentScope, right: DocumentScope): boolean {
  return left.kind === right.kind && left.id === right.id
}

/**
 * `PrincipalMap` 可由其他包扩展，因此按字符串比较身份类型。
 * @param principal - 连接创建时确定的身份。
 * @returns 是否为本机所有者。
 */
export function isOwnerPrincipal(principal: { readonly kind: string }): boolean {
  return principal.kind === 'owner'
}

function isValidScope(value: unknown): value is DocumentScope {
  if (typeof value !== 'object' || value === null) return false
  const record = value as { kind?: unknown; id?: unknown }
  return (record.kind === 'project' || record.kind === 'canvas')
    && typeof record.id === 'string'
    && record.id.length > 0
}

function validateWatchRequest(request: PlaybookWatchRequest): void {
  if (request.sinceSequence !== undefined && (!Number.isSafeInteger(request.sinceSequence) || request.sinceSequence < 0)) {
    throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  }
  if (request.replayFloor !== undefined && (!Number.isSafeInteger(request.replayFloor) || request.replayFloor < 0)) {
    throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  }
  if (request.knownRevisions !== undefined) {
    for (const marker of request.knownRevisions) {
      if (typeof marker.scriptId !== 'string' || marker.scriptId.length === 0
        || !Number.isSafeInteger(marker.revision) || marker.revision < 1) {
        throw new PlaybookError('HUA_PLY_INVALID_POSITION')
      }
    }
  }
}

/**
 * 适配文字创作 Remote 查询、命令与重连订阅。
 * Host 按连接解析发起人与作用域，拒绝越权访问，并仅推送不含正文的失效帧。
 */
export class PlaybooksController extends TypertRemoteService implements Omit<Playbooks, 'estimate' | 'estimateAutoWrite' | 'run' | 'startAutoWrite' | 'verifyWritingInputs' | 'prepareModel' | 'prepareAutoWrite' | 'reconcileAutoWrite' | 'update'> {
  /** 本次 Host 控制器生命周期的唯一流代际，重启后变化。 */
  readonly epoch: string

  private readonly hostCtx: Context
  private readonly lifetime = new AbortController()
  private readonly logs = new Map<string, ScopeLog>()
  private readonly scriptScopes = new Map<ScriptId, DocumentScope>()
  private disposed = false

  /**
   * @param ctx - Host Cordis 上下文。
   * @param options - 可选的服务实例、Peer 权限解析器和流参数。
   */
  constructor(ctx: Context, private readonly options: PlaybooksControllerOptions = {}) {
    super(ctx, 'playbooksRemote', { namespace: 'playbooks' })
    this.hostCtx = ctx
    this.epoch = uuidv7()

    ctx.on('hua/playbooks/changed', event => { this.recordChanged(event) })
    ctx.on('hua/playbooks/run', event => { this.recordRun(event) })
    ctx.on('hua/playbooks/checkpoint', event => { this.recordCheckpoint(event) })

    ctx.effect(() => () => {
      this.disposed = true
      this.lifetime.abort()
      for (const log of this.logs.values()) log.listeners.clear()
      this.logs.clear()
      this.scriptScopes.clear()
    }, 'playbooks: remote watchers')
  }

  /**
   * @param scope - 已授权的作品作用域。
   * @returns 本机可供写作步骤选择的模型。
   */
  @Remote
  async listModels(scope: DocumentScope): Promise<readonly WritingModel[]> {
    const remoteCtx = this.resolveRemoteContext()
    const target = this.resolveScope(remoteCtx, scope)
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => this.service.listModels?.(target) ?? [])
  }

  /**
   * 列出当前可访问作用域下已发布的方法摘要。
   * @param scope - 目标作用域；省略时采用 Host 解析的绑定作用域。
   * @param page - 可选分页条件。
   * @returns 按更新时间和 ID 降序排列的方法摘要页。
   */
  @Remote
  listMethods(scope?: DocumentScope, page?: Page): MethodPage {
    const remoteCtx = this.resolveRemoteContext()
    const target = this.resolveScope(remoteCtx, scope)
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => this.service.listMethods(target, page))
  }

  /**
   * 读取单个已发布的方法快照。
   * @param id - 方法标识。
   * @returns 归属校验通过的方法快照。
   */
  @Remote
  method(id: MethodId): MethodSnapshot {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      const snapshot = this.service.method(id)
      if (!remoteCtx.canAccess(snapshot.scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      return snapshot
    })
  }

  /**
   * 在已授权作用域内发布不可变方法快照。
   * @param scope - 目标作用域；传 null 时采用 Host 解析的绑定作用域。
   * @param definition - 待校验的方法定义。
   * @returns 新发布的方法快照。
   */
  @Remote
  publish(scope: DocumentScope | null, definition: PublishMethodInput): MethodSnapshot {
    const remoteCtx = this.resolveRemoteContext()
    const target = this.resolveScope(remoteCtx, scope)
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => this.service.publish(target, definition))
  }

  /** 复制为独立方法。
   * @param scope - 项目或独立画布。
   * @param id - 当前库中的方法标识。
   * @param name - 新名称。
   * @returns 新发布的方法。
   */
  @Remote
  copyMethod(scope: DocumentScope, id: MethodId, name: string): MethodSnapshot {
    const remoteCtx = this.resolveRemoteContext()
    const target = this.resolveScope(remoteCtx, scope)
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => this.service.copyMethod(target, id, name))
  }

  /** 换名后旧作品仍使用原方法。
   * @param scope - 项目或独立画布。
   * @param id - 当前库中的方法标识。
   * @param name - 新名称。
   * @returns 新发布的方法。
   */
  @Remote
  renameMethod(scope: DocumentScope, id: MethodId, name: string): MethodSnapshot {
    const remoteCtx = this.resolveRemoteContext()
    const target = this.resolveScope(remoteCtx, scope)
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => this.service.renameMethod(target, id, name))
  }

  /** 从库中移除，保留旧作品。
   * @param scope - 项目或独立画布。
   * @param id - 当前库中的方法标识。
   */
  @Remote
  deleteMethod(scope: DocumentScope, id: MethodId): void {
    const remoteCtx = this.resolveRemoteContext()
    const target = this.resolveScope(remoteCtx, scope)
    this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => { this.service.deleteMethod(target, id) })
  }

  /** 设置新建作品的默认方法，传 null 恢复内置方法。
   * @param scope - 项目或独立画布。
   * @param id - 当前库中的方法标识。
   */
  @Remote
  setDefaultMethod(scope: DocumentScope, id: MethodId | null): void {
    const remoteCtx = this.resolveRemoteContext()
    const target = this.resolveScope(remoteCtx, scope)
    this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => { this.service.setDefaultMethod(target, id) })
  }

  /**
   * @param scope - 导入目标。
   * @param json - 选取的文件内容。
   * @returns 校验过的写作指导，确认后调用 publish。
   */
  @Remote
  previewMethodImport(scope: DocumentScope, json: string): MethodDefinition {
    const remoteCtx = this.resolveRemoteContext()
    this.resolveScope(remoteCtx, scope)
    return this.execute(remoteCtx, 'HUA_PLY_INVALID_METHOD', () => previewMethodImport(json))
  }

  /**
   * 在已授权作用域内创建作品。
   * @param scope - 目标作用域；传 null 时采用 Host 解析的绑定作用域。
   * @param input - 标题、方法和原文起点。
   * @returns 修订 1 的作品视图。
   */
  @Remote
  create(scope: DocumentScope | null, input: CreateScriptInput): ScriptView {
    const remoteCtx = this.resolveRemoteContext()
    const target = this.resolveScope(remoteCtx, scope)
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      const created = this.service.create(target, input)
      this.scriptScopes.set(created.id, created.scope)
      return created
    })
  }

  /**
   * @param scope - 窗口绑定的目标域。
   * @param input - 带幂等键的作品与原文。
   * @returns 已提交作品。
   */
  @Remote
  createFromText(scope: DocumentScope | null, input: CreateFromTextInput): ScriptView {
    const remoteCtx = this.resolveRemoteContext()
    const target = this.resolveScope(remoteCtx, scope)
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      const created = this.service.createFromText(target, input, 'person')
      this.scriptScopes.set(created.id, created.scope)
      return created
    })
  }

  /**
   * @param edit - 作品与预期修订。
   * @param change - 本次编辑。
   * @returns 更新后视图。
   */
  @Remote
  async update(edit: Edit, change: ScriptChange): Promise<ScriptView> {
    const remoteCtx = this.resolveRemoteContext()
    if ('fileName' in change) {
      const view = this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => this.assertScriptAccessible(remoteCtx, edit.scriptId))
      await admitMaterialAttachment(this.hostCtx, view, edit.expectedRevision, change)
    }
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      this.assertScriptAccessible(remoteCtx, edit.scriptId)
      return this.service.update(edit, change)
    })
  }

  /** @param edit - 待删除作品与预期修订。 */
  @Remote({ name: 'removeScript' })
  remove(edit: Edit): void {
    const remoteCtx = this.resolveRemoteContext()
    this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      this.assertScriptAccessible(remoteCtx, edit.scriptId)
      this.service.remove(edit)
      this.scriptScopes.delete(edit.scriptId)
    })
  }

  /**
   * 列出当前可访问作用域下的作品摘要。
   * @param scope - 目标作用域；省略时采用 Host 解析的绑定作用域。
   * @param page - 可选分页条件。
   * @returns 按更新时间和 ID 降序排列的作品摘要页。
   */
  @Remote
  list(scope?: DocumentScope, page?: Page): PageOf<ScriptSummary> {
    const remoteCtx = this.resolveRemoteContext()
    const target = this.resolveScope(remoteCtx, scope)
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      const result = this.service.list(target, page)
      for (const item of result.items) this.scriptScopes.set(item.id, item.scope)
      return result
    })
  }

  /**
   * 读取指定作品及焦点位置的独立快照。
   * @param id - 作品标识。
   * @param suggestions - 仅在需要审阅更新建议时计算逐处对照。
   * @param focus - 可选焦点位置。
   * @returns 归属校验通过的作品视图。
   */
  @Remote
  read(id: ScriptId, focus?: Position, suggestions?: boolean): ScriptView {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      const view = this.service.read(id, focus, suggestions)
      if (!remoteCtx.canAccess(view.scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      this.scriptScopes.set(view.id, view.scope)
      return view
    })
  }

  /**
   * @param id - 作品标识。
   * @returns 已授权作品的全部检查点摘要。
   */
  @Remote
  history(id: ScriptId): ScriptHistory {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      const history = this.service.history(id)
      if (!remoteCtx.canAccess(history.scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      return history
    })
  }

  /**
   * 估算单个就绪位置的输入材料与费用上限。
   * @param step - 作品修订及单步位置。
   * @returns 锁定输入和费用上限的报价。
   */
  @Remote
  async estimate(step: Step): Promise<Quote> {
    const remoteCtx = this.resolveRemoteContext()
    if (this.service.prepareModel) {
      await this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
        const { scope } = this.assertScriptAccessible(remoteCtx, step.scriptId)
        return this.service.prepareModel?.(scope, step)
      })
    }
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      this.assertScriptAccessible(remoteCtx, step.scriptId)
      return this.service.estimate(step)
    })
  }

  /**
   * 复核 Host 审批与作用域后启动单步生成运行。
   * @param step - 报价覆盖的作品修订与位置。
   * @param quoteId - 报价标识。
   * @param requestId - 幂等请求标识。
   * @returns 已登记的运行视图。
   */
  @Remote
  async run(step: Step, quoteId: QuoteId, requestId: RequestId): Promise<RunView> {
    const remoteCtx = this.resolveRemoteContext()
    await this.verifyWritingInputs(remoteCtx, step.scriptId, 'step', requestId)
    return this.execute(remoteCtx, 'HUA_PLY_OUTCOME_UNKNOWN', () => {
      this.assertScriptAccessible(remoteCtx, step.scriptId)
      return this.service.run(step, quoteId, requestId)
    })
  }

  /**
   * 估算指定分集阶段从当前未完成处连写至目标集的范围与总费用上限。
   * @param request - 作品修订、分集阶段与目标终点集号。
   * @returns 锁定范围、步骤数与总费用上限的连写报价。
   */
  @Remote
  async estimateAutoWrite(request: AutoWriteRequest): Promise<AutoWriteQuote> {
    const remoteCtx = this.resolveRemoteContext()
    if (this.service.prepareAutoWrite) {
      await this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
        const { scope } = this.assertScriptAccessible(remoteCtx, request.scriptId)
        return this.service.prepareAutoWrite?.(scope, request)
      })
    }
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      this.assertScriptAccessible(remoteCtx, request.scriptId)
      return this.service.estimateAutoWrite(request)
    })
  }

  /**
   * 复核 Host 审批与作用域后启动分集自动连写。
   * @param request - 报价覆盖的作品修订、分集阶段与终点集号。
   * @param quoteId - 连写报价标识。
   * @param requestId - 幂等请求标识。
   * @returns 已登记的连写运行状态。
   */
  @Remote
  async startAutoWrite(request: AutoWriteRequest, quoteId: QuoteId, requestId: RequestId): Promise<AutoWriteView> {
    const remoteCtx = this.resolveRemoteContext()
    await this.verifyWritingInputs(remoteCtx, request.scriptId, 'auto', requestId)
    return this.execute(remoteCtx, 'HUA_PLY_OUTCOME_UNKNOWN', () => {
      this.assertScriptAccessible(remoteCtx, request.scriptId)
      return this.service.startAutoWrite(request, quoteId, requestId)
    })
  }

  /**
   * 请求停止指定作品当前的分集连写并取消在途单步运行。
   * @param id - 作品标识。
   * @param autoWriteId - 发出停止请求时看到的连写标识。
   * @returns 停止连写后的最新作品视图。
   */
  @Remote
  stopAutoWrite(id: ScriptId, autoWriteId: AutoWriteId): ScriptView {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_OUTCOME_UNKNOWN', () => {
      this.assertScriptAccessible(remoteCtx, id)
      return this.service.stopAutoWrite(id, autoWriteId)
    })
  }

  /**
   * 请求取消指定工作台运行。
   * @param runId - 工作台运行标识。
   * @returns 取消或终态保留后的运行视图。
   */
  @Remote
  cancel(runId: RunId): RunView {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_OUTCOME_UNKNOWN', () => {
      const view = this.service.cancel(runId)
      this.assertScriptAccessible(remoteCtx, view.scriptId)
      return view
    })
  }

  /**
   * 核对 CHN 持久状态，按报价中的确认方式处理新候选。
   * @param runId - 工作台运行标识。
   * @returns 核对后的运行视图。
   */
  @Remote
  reconcile(runId: RunId): RunView {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_OUTCOME_UNKNOWN', () => {
      const view = this.service.reconcile(runId)
      this.assertScriptAccessible(remoteCtx, view.scriptId)
      return view
    })
  }

  /**
   * 以 Host 解析的人工发起人身份采纳或拒绝当前待审候选。
   * @param edit - 作品及预期并发修订。
   * @param runId - 当前待审运行标识。
   * @param action - 整份或逐处采纳、拒绝、恢复候选。
   * @returns 处理后的作品视图。
   */
  @Remote
  decide(edit: Edit, runId: RunId, action: DraftDecision): ScriptView {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_OUTCOME_UNKNOWN', () => {
      this.assertScriptAccessible(remoteCtx, edit.scriptId)
      return this.service.decide(edit, runId, action)
    })
  }

  /**
   * 确认该位置已绑定稿件的手改或恢复版本。
   * @param step - 作品修订与单步位置。
   * @param draft - 已提交的 DOC 当前版本引用。
   * @returns 确认后的作品视图。
   */
  @Remote
  amend(step: Step, draft: BasisRef): ScriptView {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      this.assertScriptAccessible(remoteCtx, step.scriptId)
      return this.service.amend(step, draft)
    })
  }

  /** @param target - 所选历史结果。
   * @returns 对当前稿件及后续步骤的影响。
   */
  @Remote
  previewReopen(target: ReopenTarget): ReopenPreview {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      this.assertScriptAccessible(remoteCtx, target.scriptId)
      return this.service.previewReopen(target)
    })
  }

  /** @param target - 作者确认的历史结果。
   * @param fingerprint - 同一预览返回的摘要。
   * @returns 切换后的写作位置。
   */
  @Remote
  reopen(target: ReopenTarget, fingerprint: string): ScriptView {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_OUTCOME_UNKNOWN', () => {
      this.assertScriptAccessible(remoteCtx, target.scriptId)
      return this.service.reopen(target, fingerprint, 'person')
    })
  }

  /**
   * @param id - 作品标识。
   * @param options - 文件格式与阶段范围。
   * @returns 已采用稿件及导出前需确认的问题。
   */
  @Remote
  exportWork(id: ScriptId, options: WorkExportOptions): WorkExport {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      this.assertScriptAccessible(remoteCtx, id)
      return this.service.exportWork(id, options)
    })
  }
  /**
   * 获取指定分集或全剧的有效交付稿版本引用。
   * @param id - 作品标识。
   * @param episode - 分集编号或全剧的 null。
   * @returns 确切的 DOC 版本引用与作品人物设定副本。
   */
  @Remote
  handoff(id: ScriptId, episode: number | null): ScriptHandoff {
    const remoteCtx = this.resolveRemoteContext()
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      this.assertScriptAccessible(remoteCtx, id)
      return this.service.handoff(id, episode)
    })
  }

  /**
   * 订阅作用域（或单部作品）的失效通知流，支持断线按游标续传、超窗/重启 reset 以及遗漏事件按修订补读。
   * @param request - 作用域、可选作品筛选、断线游标及客户端已知修订。
   * @param signal - 断开或取消订阅时中止的信号。
   * @returns 不含文档正文的失效通知帧异步流。
   */
  @Remote({ mode: 'stream' })
  watch(request: PlaybookWatchRequest, signal: AbortSignal): AsyncIterable<PlaybookWatchFrame> {
    const remoteCtx = this.resolveRemoteContext()
    validateWatchRequest(request)
    const scope = this.resolveScope(remoteCtx, request.scope)
    const targetScriptId = request.scriptId
    if (targetScriptId !== undefined) {
      this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
        this.assertScriptAccessible(remoteCtx, targetScriptId, scope)
      })
    }

    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    if (this.disposed || lifetime.aborted) {
      return (async function* () {})()
    }

    const log = this.getOrCreateLog(scope)
    let pendingResetReason = this.planInitialResetReason(remoteCtx, scope, log, request)
    const initialSequence = pendingResetReason !== undefined ? 0 : (request.sinceSequence ?? log.sequence)
    const initialEpoch = pendingResetReason !== undefined ? undefined : this.epoch
    const initialFloor = pendingResetReason !== undefined ? 0 : log.replayFloor

    const maxQueueSize = this.options.stream?.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE
    const pageSize = this.options.stream?.pageSize ?? DEFAULT_STREAM_PAGE_SIZE
    const coalesceMs = this.options.stream?.coalesceMs ?? DEFAULT_STREAM_COALESCE_MS

    const queue: PlaybookWatchFrame[] = []
    const state: { closed: boolean; error: unknown } = { closed: false, error: undefined }
    let consumerWake: (() => void) | undefined
    let readyWake: (() => void) | undefined
    let detachListeners: (() => void) | undefined

    const wakeConsumer = (): void => {
      const resolve = consumerWake
      consumerWake = undefined
      resolve?.()
    }
    const wakeReady = (): void => {
      const resolve = readyWake
      readyWake = undefined
      resolve?.()
    }
    const close = (error?: unknown): void => {
      if (state.closed) return
      state.closed = true
      queue.length = 0
      if (error !== undefined) state.error = error
      detachListeners?.()
      detachListeners = undefined
      // 同步标记内部事件流关闭且不等待自身 pending Promise，避免在泵回调内死锁或反复重启。
      void stream.close()
      wakeConsumer()
      wakeReady()
    }
    const isActive = (): boolean => (
      !this.disposed && !state.closed && !lifetime.aborted && remoteCtx.canAccess(scope)
    )

    const stream = new PlaybookEventStream<PlaybookWatchFrame>({
      sinceSequence: initialSequence,
      ...(initialEpoch !== undefined ? { streamEpoch: initialEpoch } : {}),
      replayFloor: initialFloor,
      pageSize,
      coalesceMs,
      ready: async () => {
        while (queue.length >= maxQueueSize && isActive()) {
          await new Promise<void>(resolve => { readyWake = resolve })
        }
        if (!isActive()) {
          close()
          return false
        }
        return true
      },
      read: (after, limit, epoch) => {
        if (!isActive()) {
          close()
          return []
        }
        if (pendingResetReason !== undefined) {
          const reason = pendingResetReason
          pendingResetReason = undefined
          return [this.buildResetFrame(remoteCtx, scope, log, reason, request.scriptId, request.knownRevisions)]
        }
        if (epoch !== undefined && epoch !== this.epoch) {
          return [this.buildResetFrame(remoteCtx, scope, log, 'epoch_changed', request.scriptId)]
        }
        if (after < log.replayFloor || after > log.sequence) {
          return [this.buildResetFrame(remoteCtx, scope, log, 'cursor_expired', request.scriptId)]
        }
        const matched: PlaybookWatchFrame[] = []
        for (const entry of log.entries) {
          if (entry.sequence <= after) continue
          if (request.scriptId !== undefined && entry.scriptId !== request.scriptId) continue
          matched.push(entry.frame)
          if (matched.length >= limit) break
        }
        return matched
      },
      project: frame => {
        if (!isActive()) {
          close()
          return frame
        }
        return structuredClone(frame)
      },
      send: frame => {
        if (!isActive()) {
          close()
          return
        }
        queue.push(frame)
        wakeConsumer()
      },
      fail: error => {
        close(error)
      },
    })

    const onScopeEvent = (sequence: number): void => {
      if (this.disposed || state.closed || lifetime.aborted) return
      if (!remoteCtx.canAccess(scope)) {
        close()
        return
      }
      stream.notify(sequence)
    }
    const onAbort = (): void => {
      close()
    }

    log.listeners.add(onScopeEvent)
    lifetime.addEventListener('abort', onAbort, { once: true })
    detachListeners = () => {
      log.listeners.delete(onScopeEvent)
      lifetime.removeEventListener('abort', onAbort)
    }
    void stream.wake()

    const sanitize = (error: unknown): Error => this.sanitizeError(error, 'HUA_PLY_STORAGE_FAILED')
    return (async function* () {
      try {
        while (true) {
          if (state.error !== undefined) throw sanitize(state.error)
          if (!isActive()) {
            close()
            break
          }
          const next = queue.shift()
          if (next !== undefined) {
            wakeReady()
            yield next
            continue
          }
          await new Promise<void>(resolve => { consumerWake = resolve })
        }
      } finally {
        close()
        await stream.close()
      }
    })()
  }

  /**
   * 订阅作品正在写的正文与进度。
   * @param id - 作品标识。
   * @param signal - 断开或取消订阅时中止的信号。
   * @returns 首帧为当前全文，断线后重新订阅即可恢复显示。
   */
  @Remote({ mode: 'stream' })
  async *watchWriting(id: ScriptId, signal: AbortSignal): AsyncIterable<WritingFrame> {
    const remoteCtx = this.resolveRemoteContext()
    const { scope } = this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => this.assertScriptAccessible(remoteCtx, id))
    const frames = this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () =>
      this.service.watchWriting(id, AbortSignal.any([signal, this.lifetime.signal])))
    for await (const frame of frames) {
      if (!remoteCtx.canAccess(scope)) return
      yield frame
    }
  }

  private get service(): Playbooks {
    return this.options.service ?? this.hostCtx.playbooks
  }

  private resolveRemoteContext(): PlaybookRemoteContext {
    if (this.disposed) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    const peer = this.ctx.invocation?.peer
    if (!peer) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    if (this.options.resolveContext) {
      const resolved = this.options.resolveContext(peer)
      if (!resolved) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      return {
        ...(resolved.scope ? { scope: resolved.scope } : {}),
        canAccess: resolved.canAccess,
        ...(resolved.approved ? { approved: resolved.approved } : {}),
        ...(resolved.approvedAutoWrite ? { approvedAutoWrite: resolved.approvedAutoWrite } : {}),
        author: PERSON_INITIATOR,
        peerId: peer.id,
      }
    }
    const isOwner = isOwnerPrincipal(peer.principal)
    return {
      canAccess: () => isOwner,
      author: PERSON_INITIATOR,
      peerId: peer.id,
    }
  }

  private resolveScope(remoteCtx: PlaybookRemoteContext, requested?: DocumentScope | null): DocumentScope {
    const candidate = requested ?? remoteCtx.scope
    if (!isValidScope(candidate) || !remoteCtx.canAccess(candidate)) {
      throw new PlaybookError('HUA_PLY_NOT_FOUND')
    }
    return candidate
  }

  private async verifyWritingInputs(remoteCtx: PlaybookRemoteContext, id: ScriptId, kind: 'step' | 'auto', requestId: RequestId) {
    try {
      await this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
        this.assertScriptAccessible(remoteCtx, id)
        return this.service.verifyWritingInputs?.(id, kind, requestId)
      })
    } catch (error) {
      throw this.sanitizeError(error, 'HUA_PLY_STORAGE_FAILED')
    }
  }

  private assertScriptAccessible(remoteCtx: PlaybookRemoteContext, scriptId: ScriptId, expectedScope?: DocumentScope): ScriptView {
    const view = this.service.read(scriptId)
    if (!remoteCtx.canAccess(view.scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    if (expectedScope !== undefined && !sameScope(view.scope, expectedScope)) {
      throw new PlaybookError('HUA_PLY_NOT_FOUND')
    }
    this.scriptScopes.set(view.id, view.scope)
    return view
  }

  private execute<T>(remoteCtx: PlaybookRemoteContext, fallbackCode: PlaybookErrorCode, fn: () => T): T {
    try {
      const run = (): T => runWithPlaybookRemoteContext(remoteCtx, fn)
      return this.options.runWithContext ? this.options.runWithContext(remoteCtx, run) : run()
    } catch (error) {
      throw this.sanitizeError(error, fallbackCode)
    }
  }

  private sanitizeError(error: unknown, fallbackCode: PlaybookErrorCode): Error {
    if (error instanceof PlaybookError) return error
    if (remoteErrorOf(error) !== undefined && error instanceof Error) return error
    return new PlaybookError(fallbackCode, {}, { cause: error })
  }

  private getOrCreateLog(scope: DocumentScope): ScopeLog {
    const key = scopeKey(scope)
    let log = this.logs.get(key)
    if (!log) {
      log = { sequence: 0, replayFloor: 0, entries: [], listeners: new Set() }
      this.logs.set(key, log)
    }
    return log
  }

  private appendEntry(scope: DocumentScope, build: (sequence: number) => ScopeLogEntry): void {
    if (this.disposed) return
    const log = this.getOrCreateLog(scope)
    const sequence = ++log.sequence
    const entry = build(sequence)
    log.entries.push(entry)
    const maxBuffered = this.options.stream?.maxBufferedEvents ?? DEFAULT_MAX_BUFFERED_EVENTS
    while (log.entries.length > maxBuffered) {
      const dropped = log.entries.shift()
      if (dropped) log.replayFloor = dropped.sequence
    }
    for (const notify of [...log.listeners]) notify(sequence)
  }

  private resolveScriptScopeForEvent(scriptId: ScriptId): DocumentScope | undefined {
    const cached = this.scriptScopes.get(scriptId)
    if (cached) return cached
    try {
      const view = this.service.read(scriptId)
      this.scriptScopes.set(view.id, view.scope)
      return view.scope
    } catch (_error) {
      // 无法解析归属作用域时丢弃通知，避免跨域泄露。
      return undefined
    }
  }

  private recordChanged(event: PlaybookChanged): void {
    if (event.scriptId !== undefined) this.scriptScopes.set(event.scriptId, event.scope)
    this.appendEntry(event.scope, sequence => ({
      sequence,
      ...(event.scriptId !== undefined ? { scriptId: event.scriptId } : {}),
      ...(event.revision !== undefined ? { revision: event.revision } : {}),
      frame: { kind: 'changed', sequence, epoch: this.epoch, event: structuredClone(event) },
    }))
  }

  private recordRun(event: PlaybookRunEvent): void {
    const scope = this.resolveScriptScopeForEvent(event.scriptId)
    if (!scope) return
    this.appendEntry(scope, sequence => ({
      sequence,
      scriptId: event.scriptId,
      frame: { kind: 'run', sequence, epoch: this.epoch, event: structuredClone(event) },
    }))
  }

  private recordCheckpoint(event: PlaybookCheckpointEvent): void {
    const scope = this.resolveScriptScopeForEvent(event.scriptId)
    if (!scope) return
    this.appendEntry(scope, sequence => ({
      sequence,
      scriptId: event.scriptId,
      revision: event.revision,
      frame: { kind: 'checkpoint', sequence, epoch: this.epoch, event: structuredClone(event) },
    }))
  }

  private collectCurrentRevisions(
    remoteCtx: PlaybookRemoteContext,
    scope: DocumentScope,
    scriptId?: ScriptId,
  ): PlaybookRevisionCursor[] {
    return this.execute(remoteCtx, 'HUA_PLY_STORAGE_FAILED', () => {
      if (scriptId !== undefined) {
        const view = this.assertScriptAccessible(remoteCtx, scriptId, scope)
        return [{ scriptId: view.id, revision: view.revision }]
      }
      const items: PlaybookRevisionCursor[] = []
      let page: Page | undefined = { limit: LIST_PAGE_LIMIT }
      while (page !== undefined) {
        const batch = this.service.list(scope, page)
        for (const summary of batch.items) {
          this.scriptScopes.set(summary.id, summary.scope)
          items.push({ scriptId: summary.id, revision: summary.revision })
        }
        page = batch.next
      }
      return items
    })
  }

  private computeStaleScripts(
    remoteCtx: PlaybookRemoteContext,
    scope: DocumentScope,
    scriptId?: ScriptId,
    knownRevisions?: readonly PlaybookRevisionCursor[],
  ): PlaybookRevisionCursor[] {
    const current = this.collectCurrentRevisions(remoteCtx, scope, scriptId)
    if (knownRevisions === undefined) return current
    const known = new Map<ScriptId, number>(knownRevisions.map(item => [item.scriptId, item.revision]))
    return current.filter(item => known.get(item.scriptId) !== item.revision)
  }

  private buildResetFrame(
    remoteCtx: PlaybookRemoteContext,
    scope: DocumentScope,
    log: ScopeLog,
    reason: PlaybookResetReason,
    scriptId?: ScriptId,
    knownRevisions?: readonly PlaybookRevisionCursor[],
  ): PlaybookResetFrame {
    return {
      kind: 'reset',
      scope,
      epoch: this.epoch,
      sequence: log.sequence,
      replayFloor: log.replayFloor,
      reason,
      staleScripts: this.computeStaleScripts(remoteCtx, scope, scriptId, knownRevisions),
    }
  }

  private planInitialResetReason(
    remoteCtx: PlaybookRemoteContext,
    scope: DocumentScope,
    log: ScopeLog,
    request: PlaybookWatchRequest,
  ): PlaybookResetReason | undefined {
    if (request.epoch === undefined || request.sinceSequence === undefined) {
      if (request.knownRevisions !== undefined) {
        const stale = this.computeStaleScripts(remoteCtx, scope, request.scriptId, request.knownRevisions)
        if (stale.length > 0) return 'revision_mismatch'
      }
      return 'initial'
    }
    if (request.epoch !== this.epoch) return 'epoch_changed'
    if (request.sinceSequence < log.replayFloor || request.sinceSequence > log.sequence) return 'cursor_expired'
    if (request.knownRevisions !== undefined) {
      const stale = this.computeStaleScripts(remoteCtx, scope, request.scriptId, request.knownRevisions)
      if (stale.length > 0) {
        const covered = new Map<ScriptId, number>()
        for (const entry of log.entries) {
          if (entry.sequence <= request.sinceSequence || entry.scriptId === undefined || entry.revision === undefined) continue
          const prev = covered.get(entry.scriptId) ?? 0
          if (entry.revision > prev) covered.set(entry.scriptId, entry.revision)
        }
        if (stale.some(item => (covered.get(item.scriptId) ?? 0) < item.revision)) {
          return 'revision_mismatch'
        }
      }
    }
    return undefined
  }
}
