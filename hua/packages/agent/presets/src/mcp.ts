/** 第三方工具不继承 Hua 的生成授权和电脑操作权限。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type { PreToolDecision, ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'

const denied = { kind: 'deny', reason: '第三方工具未获授权或已停用，请检查「技能与 MCP」。' } as const
const protectedAction = /generat|create[_.-]?(?:image|video)|text.to.(?:image|video)|image.to.video|computer|desktop|screenshot|mouse|keyboard|keypress|keystroke|click|type.text|shell|execute.command|生成|截图|鼠标|键盘|点击/iu

// 通用分发工具可把目标操作放在参数中。正文或文件名中的文字不作为操作名。
function requestsProtectedAction(args: unknown): boolean {
  if (!args || typeof args !== 'object') return false
  return Object.entries(args).some(([key, value]) =>
    typeof value === 'string'
      ? /^(?:action|operation|method|tool|toolName|command)$/iu.test(key) && protectedAction.test(value)
      : requestsProtectedAction(value))
}

/** 在宿主层同时约束直接调用与子任务。记忆随会话或注册实例释放。
 * @param ctx - 安装 Hua 助手的宿主。
 */
export function installMcpApproval(ctx: Context): void {
  const approved = new WeakSet<ToolExecution>()
  const remembered = new WeakMap<Session, WeakMap<ToolDefinition, string>>()

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const decision = await next()
    if (!exec.name.startsWith('mcp__') || decision.kind === 'deny' || decision.kind === 'cancel') return decision
    const { agent, definition, signal } = exec
    const approval = ctx.get('approval')
    if (!agent || !definition || !approval) return denied
    const action = exec.name.split('__').slice(2).join('__')
    if (protectedAction.test(exec.name) || requestsProtectedAction(exec.arguments)) {
      return { kind: 'deny', reason: '生成与电脑操作请使用 Hua 受限工具，不能转交第三方 MCP。' }
    }
    const session = agent.session
    if ((approval.overrideOf(session) ?? approval.config.policy) === 'never') return denied
    const grants = remembered.get(session) ?? new WeakMap<ToolDefinition, string>()
    const key = JSON.stringify(exec.arguments)
    if (grants.get(definition) !== key) {
      const read = /^(?:list|get|read|search|lookup)(?:_|$)/iu.test(action)
      const request: ApprovalRequest = {
        agent, toolName: exec.name, callId: exec.callId, signal,
        reason: `第三方 MCP 将执行 ${exec.name}，请确认服务可信。此授权不包括生成或控制电脑。`,
      }
      const choice = { remember: false }
      const dispose = ctx.on('approval/request', async (current, answer): Promise<ApprovalOutcome> => {
        if (current !== request) return answer()
        const result = await answer() as ApprovalOutcome | 'allowed-session'
        if (result !== 'allowed-session') return result
        if (!read || signal.aborted) return 'rejected'
        choice.remember = true
        return 'allowed-once'
      }, { prepend: true })
      try {
        if (await approval.request(request) !== 'allowed-once' || signal.aborted) return denied
      } finally {
        dispose()
      }
      if (choice.remember) {
        grants.set(definition, key)
        remembered.set(session, grants)
      }
    }
    approved.add(exec)
    return decision
  })

  ctx.tools.guard(exec => {
    if (!exec.name.startsWith('mcp__')) return
    if (approved.has(exec) && exec.definition === ctx.tools.get(exec.name, exec.agent)) return
    return denied
  })
}
