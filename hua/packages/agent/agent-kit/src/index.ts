/** Hua tool declarations and scoped metadata on the Host. */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import { defineTool, ToolArgsError, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import type {
  DefineToolOptions, InferArgs, ParameterSchemaSpec,
  ToolDefinition, ToolExecution, ValueSchemaSpec,
} from '@deepseek-ai/dsh-tools'
import type { CostEstimate } from '@hua/generation'

/** Host-only metadata shared by tool policy and preset assembly. */
export type HuaToolMetadata<Args = unknown> = {
  readonly kind: 'instant' | 'job'
  readonly requires?: readonly string[]
  readonly produces?: readonly string[]
} & (
  | { readonly sideEffect: 'read' | 'draft' }
  | {
    readonly sideEffect: 'spend'
    readonly estimate: (args: Args, exec: ToolExecution) => Promise<CostEstimate>
    /** Resolve details from the same validated inputs used by `estimate`. */
    readonly approvalDetails: (args: Args, exec: ToolExecution) => Promise<{
      readonly target?: string
      readonly model?: string
      readonly quotaSource: 'byok' | 'cloud'
    }>
  }
)

/** The metadata travels with the exact definition selected for dispatch. */
export interface HuaToolDefinition extends ToolDefinition {
  readonly hua: HuaToolMetadata
}

/**
 * Define a tool with the same argument schema for estimation and execution.
 * @param options - Harness definition plus its Hua metadata.
 * @returns A scoped registration candidate with a validated estimate callback.
 */
export function defineHuaTool<const S extends ParameterSchemaSpec, const O extends ValueSchemaSpec>(
  options: DefineToolOptions<S, O> & { readonly hua: HuaToolMetadata<InferArgs<S>> },
): HuaToolDefinition {
  const { hua } = options
  const tool = defineTool<S, O>(options)
  if (hua.sideEffect !== 'spend') return { ...tool, hua }
  return {
    ...tool,
    hua: {
      ...hua,
      async estimate(args, exec) {
        const violations = validateJsonSchemaValue(tool.parameters, args, '')
        if (violations.length) throw new ToolArgsError(violations)
        return hua.estimate(args as InferArgs<S>, exec)
      },
      async approvalDetails(args, exec) {
        const violations = validateJsonSchemaValue(tool.parameters, args, '')
        if (violations.length) throw new ToolArgsError(violations)
        return hua.approvalDetails(args as InferArgs<S>, exec)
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

  constructor(ctx: Context) {
    super(ctx, 'huaTools')
    this.tools = ctx.tools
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

declare module '@deepseek-ai/cordis' {
  interface Context { huaTools: HuaToolRegistry }
}

export const name = 'hua-agent-kit'
export const inject = ['tools']

/**
 * Install the Host registry used by policy and preset assembly.
 * @param ctx - Plugin context owning the registry.
 */
export function apply(ctx: Context): void {
  new HuaToolRegistry(ctx)
}
