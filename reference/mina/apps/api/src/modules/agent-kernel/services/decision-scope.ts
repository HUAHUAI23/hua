import type { MinaDbTransaction } from '../../../db/client'
import type { GateRecord, SessionRecord } from '../agent-kernel.repository'
import { ToolRejectedError, type AgentTool, type ToolContext } from '../public/capability'
import { nowIso, objectiveKeyOf, type KernelDeps } from './kernel-deps'

const revoked = () => new ToolRejectedError('This specific action no longer has a current decision or execution lease. Read the current state and ask again if needed.')

/** Only the kernel creates a write capability, for one claimed call. No open transaction while
 * looking up media, preparing a diff or asking the person. */
export const decisionScope = (deps: KernelDeps, session: SessionRecord, tool: AgentTool,
  callId: string, workerId: string, runId?: string, pack?: string): Pick<ToolContext, 'answeredQuestion' | 'commit' | 'latestInput' | 'updatePackState'> => {
  const { repository } = deps
  let answer: GateRecord | undefined
  const latest = async (subject: string, tx?: MinaDbTransaction) => {
    const gates = await repository.listGates(session.id, 100, tx)
    const gate = [...gates].reverse().find(g => g.kind === 'question' && g.tool === tool.name)
    if (!gate || gate.status !== 'answered' || gate.resolvedByUserId !== session.userId || !gate.resolvedAt ||
      !gate.resolution?.optionId || gate.resolution.byMessage || gate.resolution.text || gate.accountId !== session.accountId ||
      gate.toolVersion !== (tool.version ?? 1) || gate.permissionRevision !== session.permissionRevision ||
      gate.args?.subject !== subject || gate.args.beneficiary && gate.args.beneficiary !== callId ||
      gate.objectiveId !== session.activeObjectiveId) return undefined
    if (gate.objectiveId) {
      const objective = await repository.findObjective(gate.objectiveId, tx)
      if (!objective || objective.revision !== gate.objectiveRevision || objective.controlRevision !== gate.controlRevision) return undefined
    }
    return gate
  }
  const check = async (current: SessionRecord, tx: MinaDbTransaction) => {
    if (current.paused || current.permissionRevision !== session.permissionRevision || current.userId !== session.userId
      || current.accountId !== session.accountId || current.activeObjectiveId !== session.activeObjectiveId
      || runId && (current.activeRun?.runId !== runId || current.activeRun.interruptedBy)) throw revoked()
    const call = await repository.findToolCall(session.id, callId, tx)
    if (!call || call.status !== 'running' || call.name !== tool.name || call.leasedBy !== workerId ||
      !call.leaseUntil || call.leaseUntil <= nowIso(deps)) throw revoked()
    if (call.objectiveId) {
      const objective = await repository.findObjective(call.objectiveId, tx)
      if (!objective || !['active', 'waiting'].includes(objective.status) ||
        objective.revision !== call.objectiveRevision || objective.controlRevision !== call.controlRevision) throw revoked()
    }
    if (answer) {
      const bound = await latest(String(answer.args?.subject), tx)
      if (!bound || bound.id !== answer.id || !await repository.bindDecision(bound, callId, tx)) throw revoked()
    }
  }
  return {
    async latestInput() {
      if (!pack) return undefined
      const item = await repository.findLatestUserItem(session.id)
      if (!item?.refId || item.sessionId !== session.id) return undefined
      // The inbox can create a fresh objective after inserting its first message.
      // A later wake can cite that message only within its recorded goal.
      if ((!runId || item.runId !== runId) && item.payload.objectiveKey !== objectiveKeyOf(session)) return undefined
      const questions = (await repository.listGates(session.id, 100)).filter(g =>
        g.kind === 'question' && g.pack === pack && g.tool && g.accountId === session.accountId
        && g.objectiveId === session.activeObjectiveId).reverse()
      // A button answer is a newer instruction even though it adds no chat
      // message. A previous quote must never undo it on the next automatic wake.
      const decision = questions.find(g => g.tool === tool.name && (g.status === 'open' || g.status === 'answered'))
      if (decision?.status === 'open') return undefined
      if (decision) {
        const notice = await repository.findItemByRef(session.id, 'notice', 'gate:' + decision.id)
        if (!notice || notice.seq >= item.seq) return undefined
      }
      const gate = questions.find(g => g.resolvedByUserId === session.userId &&
        g.status === 'superseded' && g.resolution?.byMessage && g.resolution.replyId === item.refId)
      const attachments = Array.isArray(item.payload.attachments) ? item.payload.attachments : []
      return { id: item.refId, text: String(item.payload.text ?? ''),
        images: attachments.flatMap(file => file?.kind === 'image' && typeof file.handle === 'string' ? [file.handle] : []),
        ...(gate?.tool && typeof gate.args?.subject === 'string' ? { question: { id: gate.id, tool: gate.tool, subject: gate.args.subject } } : {}) }
    },
    async updatePackState(update) {
      if (!pack) throw revoked()
      const locked = await repository.lockSession(session.id, async (current, tx) => {
        await check(current, tx)
        const stored = current.workspaces[pack]
        if (!stored) throw revoked()
        const state = update(stored.state ?? {})
        return { value: true, patch: { workspaces: { ...current.workspaces, [pack]: { ...stored, state } } } }
      })
      if (!locked) throw revoked()
    },
    async answeredQuestion(subject) {
      answer = await latest(subject)
      return answer?.resolution?.optionId ? { gateId: answer.id, optionId: answer.resolution.optionId } : undefined
    },
    async commit<T>(write: (tx: MinaDbTransaction) => Promise<T>) {
      const locked = await repository.lockSession(session.id, async (current, tx) => {
        await check(current, tx)
        return { value: await write(tx) }
      })
      if (!locked) throw revoked()
      return locked.value
    },
  }
}
