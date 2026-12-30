/** Hua tool declarations and scoped metadata on the Host. */

import { Service, type Context } from '@deepseek-ai/cordis'
import { NamedEntries, ScopedLayers, type ScopeKey } from '@deepseek-ai/dsh-scope'
import { defineTool, ToolArgsError, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import type {
  DefineToolOptions, InferArgs, ParameterSchemaSpec,
  PreToolDecision, ToolDefinition, ToolExecution, ValueSchemaSpec,
} from '@deepseek-ai/dsh-tools'
import type { CostEstimate, GenerationService, ValidatedGeneration } from '@hua/generation'
import type { ApprovalTargets } from './approval-targets.ts'
import { installCanvasSelection } from './canvas-selection.ts'
import { taskTools, type TaskHandler } from './tasks.ts'

export { assistantGeneration, chooseGenerationDefault, generationDetails } from './canvas-generation.ts'
export { approvalTargets, type ApprovalTargets } from './approval-targets.ts'
export type { CanvasSelection } from '@hua/canvas/selection'
export { productionProject, type CanvasSelectionEvent } from './canvas-selection.ts'
export type { TaskHandler, TaskReport } from './tasks.ts'

/** Host-only metadata shared by tool policy and preset assembly. */
export type HuaToolMetadata<Args = unknown> = {
  readonly kind: 'instant' | 'job'
  readonly requires?: readonly string[]
  readonly produces?: readonly string[]
} & (
  | { readonly sideEffect: 'read' | 'draft' }
  | {
    readonly sideEffect: 'model'
    /** Bind validated model inputs and return the accounting reservation, without a user approval. */
    readonly prepare: (args: Args, exec: ToolExecution) => Promise<CostEstimate>
  }
  | {
    readonly sideEffect: 'spend'
    readonly estimate: (args: Args, exec: ToolExecution) => Promise<CostEstimate>
    /** Resolve details from the same validated inputs used by `estimate`. */
    readonly approvalDetails: (args: Args, exec: ToolExecution) => Promise<{
      readonly canvasId?: string
      readonly target?: string
      readonly targets?: ApprovalTargets
      readonly model?: string
      /** Submitted parameters that decide the price, such as `resolution`. Shown with the estimate and kept in the audit log. */
      readonly spec?: Readonly<Record<string, string>>
      readonly quotaSource: 'byok' | 'cloud'
      /** Complete input identity used to bind approval to the estimate. */
      readonly snapshot?: unknown
    }>
  }
)

/** The metadata travels with the exact definition selected for dispatch. */
export interface HuaToolDefinition extends ToolDefinition {
  readonly hua: HuaToolMetadata
  /** 仅当此次执行已绑定原结果的读取方法时才跳过估价。 */
  readonly prepareReplay?: (exec: ToolExecution) => boolean
}

/**
 * Define a tool with the same argument schema for estimation and execution.
 * @param options - Harness definition plus its Hua metadata.
 * @returns A scoped registration candidate with a validated estimate callback.
 */
export function defineHuaTool<const S extends ParameterSchemaSpec, const O extends ValueSchemaSpec>(
  options: DefineToolOptions<S, O> & {
    readonly hua: HuaToolMetadata<InferArgs<S>>
    /** 为已受理的调用返回只读取结果的处理函数。新调用返回 undefined，照常审批。 */
    readonly replay?: (args: InferArgs<S>, exec: ToolExecution) => DefineToolOptions<S, O>['execute'] | undefined
  },
): HuaToolDefinition {
  const { hua, replay } = options
  const replays = new WeakMap<ToolExecution, DefineToolOptions<S, O>['execute']>()
  const tool = defineTool<S, O>({
    ...options,
    execute(args, exec) {
      const selection = exec.agent?.ctx.get('canvasSelection')
      const read = replays.get(exec)
      const run = () => read ? read(args, exec) : options.execute(args, exec)
      return selection ? selection.run(exec, run) : run()
    },
  })
  function validated(args: unknown): InferArgs<S> {
    const violations = validateJsonSchemaValue(tool.parameters, args, '')
    if (violations.length) throw new ToolArgsError(violations)
    return args as InferArgs<S>
  }
  if (hua.sideEffect === 'model') {
    return { ...tool, hua: {
      ...hua,
      async prepare(args, exec) {
        const input = validated(args)
        const selection = exec.agent?.ctx.get('canvasSelection')
        const prepare = () => hua.prepare(input, exec)
        return selection ? selection.run(exec, prepare) : prepare()
      },
    } }
  }
  if (hua.sideEffect !== 'spend') return { ...tool, hua }
  return {
    ...tool,
    ...(replay && {
      prepareReplay(exec: ToolExecution) {
        const read = replay(validated(exec.arguments), exec)
        if (!read) return false
        replays.set(exec, read)
        return true
      },
    }),
    hua: {
      ...hua,
      async estimate(args, exec) {
        return hua.estimate(validated(args), exec)
      },
      async approvalDetails(args, exec) {
        return hua.approvalDetails(validated(args), exec)
      },
    },
  }
}

/**
 * Render a concise model-facing summary without serializing result metadata.
 * @param summary - Public tool result text.
 * @returns Native text content for an output renderer.
 */
export function huaToolText(summary: string): { type: 'text'; text: string }[] {
  return [{ type: 'text', text: summary }]
}

function isHuaTool(tool: ToolDefinition | undefined): tool is HuaToolDefinition {
  return tool !== undefined && 'hua' in tool
}

function findHuaTool(tool: ToolDefinition | undefined): HuaToolDefinition | undefined {
  if (!tool || isHuaTool(tool)) return tool
  if (!tool.origin) return undefined
  const seen = new Set<ToolDefinition>([tool])
  for (let origin: ToolDefinition | undefined = tool.origin; origin && !seen.has(origin); origin = origin.origin) {
    if (isHuaTool(origin)) return origin
    seen.add(origin)
  }
  return undefined
}

/** Metadata view over the Harness registry, sharing its scope, shadowing and lifetime. */
export class HuaToolRegistry extends Service {
  private readonly tools: Context['tools']

  private readonly tasks = new ScopedLayers(
    () => new NamedEntries<TaskHandler>(kind => new Error(`后台任务类型重复登记：${kind}`)),
    () => {},
  )

  constructor(ctx: Context) {
    super(ctx, 'huaTools')
    this.tools = ctx.tools
    const visible = (scope?: ScopeKey) => this.tasks.merge(scope, layer => layer)
    const pair = taskTools(exec => visible(exec.agent).values())
    ctx.tools.include({
      get: (name, scope) => visible(scope).size ? pair.find(tool => tool.name === name) : undefined,
      getAll: scope => visible(scope).size ? pair : [],
    })
  }

  /**
   * @param kind - 作用域内唯一的后台任务类型。
   * @param handler - 负责访问检查、读取和取消的模块实现。
   * @returns 移除该模块登记的清理函数。
   */
  registerTask(kind: string, handler: TaskHandler): () => void {
    return this.tasks.effect(this.ctx, layer => layer.insert(kind, handler), { label: `hua task: ${kind}` })
  }

  /**
   * @param tool - Tool contributed by the calling plugin or Agent.
   * @returns Disposer removing both the tool and its metadata.
   */
  register(tool: HuaToolDefinition): () => void {
    // Registration belongs to the caller's fiber and Agent scope.
    const tools = this.ctx.get('tools')
    if (!tools) throw new Error('Registering a Hua tool requires a tools service in the calling context.')
    return tools.register(tool)
  }

  /**
   * @param name - Model-facing tool name.
   * @param scope - Agent whose visible tools to inspect.
   * @returns Metadata for the visible Hua definition, if any.
   */
  get(name: string, scope?: ScopeKey): HuaToolMetadata | undefined {
    return findHuaTool(this.tools.get(name, scope))?.hua
  }

  /**
   * @param scope - Agent whose visible tools to inspect.
   * @returns Visible Hua tools for preset assembly.
   */
  list(scope?: ScopeKey): readonly HuaToolDefinition[] {
    return this.tools.getAll(scope).flatMap(tool => {
      const source = findHuaTool(tool)
      if (!source) return []
      return source === tool ? source : { ...tool, hua: source.hua }
    })
  }
}

type GenerationMode = 'confirm' | 'direct' | 'budgeted'

/** Scoped Host policy for one spend invocation. */
export interface HuaSpendPolicy {
  /** Host-only choice captured before preparing this invocation. */
  generationMode?(exec: ToolExecution): GenerationMode
  /** Replace this invocation's initial reservation before dispatch. Reject if the new total exceeds the budget. */
  reprice?(exec: ToolExecution, estimate: CostEstimate): Promise<void>
  /**
   * @param exec - Current invocation, including caller and cancellation.
   * @param estimate - Estimated cost of the validated arguments.
   * @returns Only true authorizes dispatch. User and budget denials have distinct model feedback.
   */
  approve(exec: ToolExecution, estimate: CostEstimate): Promise<boolean | 'budget-exceeded' | 'approval-denied'>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    huaTools: HuaToolRegistry
    huaSpendPolicy: HuaSpendPolicy
  }
}

export const name = 'hua-agent-kit'
export const inject = ['tools', 'sessionProjections']

const modes = new WeakMap<ToolExecution, GenerationMode>()
const approved = new WeakMap<ToolExecution, HuaSpendPolicy>()

/**
 * @param exec - Current Host invocation.
 * @returns Whether a direct call must reserve its latest total before dispatch.
 */
export function budgetedGeneration(exec: ToolExecution): boolean {
  return modes.get(exec) === 'budgeted'
}

/**
 * @param exec - Current Host invocation.
 * @param generation - Host pricing service.
 * @param task - Validated generation inputs.
 * @param source - Resolved billing source.
 * @returns Direct calls with a budget retain a real price for accounting without fixing a price ceiling.
 */
export async function generationQuote(exec: ToolExecution, generation: GenerationService, task: ValidatedGeneration, source: 'byok' | 'cloud'): Promise<CostEstimate> {
  const mode = modes.get(exec)
  const price = await generation.quote(task, source, exec.signal, mode === 'direct')
  return mode === 'budgeted' ? { ...price, direct: true } : price
}

/**
 * @param exec - Invocation that owns the reservation.
 * @param estimate - Latest total for the same inputs and account.
 * @returns Whether the reservation is still available for dispatch.
 */
export async function refreshBudget(exec: ToolExecution, estimate: CostEstimate): Promise<boolean> {
  if (modes.get(exec) !== 'budgeted') return true
  const policy = approved.get(exec)
  if (!policy?.reprice) return false
  await policy.reprice(exec, estimate)
  return true
}

/**
 * Install the Host registry used by policy and preset assembly.
 * @param ctx - Plugin context owning the registry.
 */
export async function apply(ctx: Context): Promise<void> {
  await installCanvasSelection(ctx)
  ctx.fiber.assertActive()
  new HuaToolRegistry(ctx)
  // 同一会话重放调用时会新建 ToolExecution。审批和预留只能由首次进入的执行持有。
  const inFlight = new Map<string, ToolExecution>()
  const callKey = (exec: Readonly<ToolExecution>) => JSON.stringify([exec.agent?.session.id, exec.callId])
  ctx.on('tools/result', exec => {
    const key = callKey(exec)
    if (inFlight.get(key) === exec) inFlight.delete(key)
  })
  const denied = {
    kind: 'deny',
    reason: '未获有效审批，不能提交。请勿自动重试，确认参数和费用后需重新审批。',
    info: { name: 'HuaSpendError', code: 'HUA_SPEND_NOT_APPROVED' },
  } as const
  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const decision = await next()
    if (decision.kind === 'deny' || decision.kind === 'cancel') return decision
    const priorPolicy = approved.get(exec)
    if (priorPolicy && priorPolicy === ctx.get('huaSpendPolicy')) return decision
    const tool = findHuaTool(exec.definition)
    if (tool?.hua.sideEffect !== 'spend' && tool?.hua.sideEffect !== 'model') return decision
    const policy = ctx.get('huaSpendPolicy')
    if (!policy) return denied
    if (exec.agent) {
      const key = callKey(exec)
      if (inFlight.has(key)) return denied
      inFlight.set(key, exec)
    }
    try {
      exec.signal.throwIfAborted()
      if (tool.hua.sideEffect === 'spend' && tool.prepareReplay?.(exec)) {
        approved.set(exec, policy)
        return decision
      }
      if (tool.hua.sideEffect === 'spend') modes.set(exec, policy.generationMode?.(exec) ?? 'confirm')
      const prepare = tool.hua.sideEffect === 'model' ? tool.hua.prepare : tool.hua.estimate
      const cost = await prepare(exec.arguments, exec)
      exec.signal.throwIfAborted()
      if (policy !== ctx.get('huaSpendPolicy')) return denied
      const allowed = await policy.approve(exec, cost)
      exec.signal.throwIfAborted()
      if (allowed === true) {
        approved.set(exec, policy)
        return decision
      }
      if (allowed === 'budget-exceeded') {
        return {
          kind: 'deny', reason: '本次预计费用将超过会话预算，或预算已用尽。请用户调整预算后再发起，勿自动重试。',
          info: { name: 'HuaSpendError', code: 'HUA_POLICY_BUDGET_EXCEEDED' },
        }
      }
      if (allowed === 'approval-denied') {
        return {
          kind: 'deny', reason: '用户已拒绝本次花费，未提交任务。请勿自动重试。',
          info: { name: 'HuaSpendError', code: 'HUA_POLICY_APPROVAL_DENIED' },
        }
      }
      return denied
    } catch (error) {
      if (error instanceof ToolArgsError) throw error
      if (exec.signal.aborted) return { kind: 'cancel' }
      ctx.logger(name).warn('Spend estimate or approval failed', { tool: exec.name })
      return denied
    }
  }, { prepend: true })

  ctx.tools.guard(exec => {
    const tool = findHuaTool(exec.definition)
    if (tool?.hua.sideEffect !== 'spend' && tool?.hua.sideEffect !== 'model') return undefined
    const policy = approved.get(exec)
    return policy && policy === ctx.get('huaSpendPolicy') ? undefined : denied
  })
}
