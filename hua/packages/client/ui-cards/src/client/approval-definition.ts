/** Projection of durable `hua/approval` Session events into read-only Chat nodes. */
import { CanvasIdSchema, MediaObjectIdSchema, NodeIdSchema } from '@hua/contracts'
import { z } from 'zod'
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {
  ConversationLocation,
  ConversationNodeContext,
  ConversationNodeDefinition,
} from '@deepseek-ai/dsh-client-ui-conversation/client'

const ordinal = z.number().int().positive().optional()
const targetsSchema = z.object({
  canvasId: CanvasIdSchema, title: z.string().trim().min(1), ordinal,
  nodes: z.array(z.object({
    nodeId: NodeIdSchema.optional(), name: z.string().trim().min(1), ordinal, video: z.boolean(),
    thumbnail: z.object({ mediaId: MediaObjectIdSchema, video: z.boolean() }).optional(),
  })).min(1),
})

/** Quote-time labels and media references. Planned asset nodes have no ID before approval. */
export type ApprovalTargets = z.infer<typeof targetsSchema>

/** Billing source recorded on spend approval requests and audit events. */
export type SpendQuotaSource = 'byok' | 'cloud'

/** Policy budget verdict recorded in `hua/approval` Session events. */
export type SpendBudgetDecision = 'allow' | 'require_approval' | 'deny_budget'

/** User interaction outcome recorded in `hua/approval` result events. */
export type SpendUserConclusion =
  | 'allowed-once'
  | 'allowed-session'
  | 'rejected'
  | 'cancelled'
  | 'unavailable'
  | 'timed-out'

/** Cost estimate displayed on spend approval cards. */
export interface SpendApprovalEstimate {
  readonly amount: number
  readonly currency: string
}

/** Parameter names and values, such as `resolution` and `720p`. */
export type SpendApprovalSpec = Readonly<Record<string, string>>

/** Validated payload of a durable `hua/approval` Session event. */
export interface HuaApprovalEventData {
  readonly targets?: ApprovalTargets
  readonly callId: string
  readonly stage: 'request' | 'result'
  readonly action: string
  readonly target?: string
  readonly model?: string
  /** Submitted parameters that decided the price. */
  readonly spec?: SpendApprovalSpec
  readonly estimate: SpendApprovalEstimate
  /** Unix milliseconds. Present for cloud quotes. */
  readonly quoteExpiresAt?: number
  readonly sessionSpent?: SpendApprovalEstimate
  readonly quotaSource: SpendQuotaSource
  readonly budgetDecision: SpendBudgetDecision
  readonly userConclusion?: SpendUserConclusion
}

/** Parsed spend metadata recovered from a policy approval reason string. */
export interface ParsedSpendApprovalReason {
  readonly action: string
  readonly target?: string
  readonly model?: string
  /** Submitted parameters that decided the price. */
  readonly spec?: SpendApprovalSpec
  readonly estimate: SpendApprovalEstimate
  readonly sessionSpent?: SpendApprovalEstimate
  readonly quotaSource: SpendQuotaSource
}

/** Display status projected for a spend approval card. */
export type HuaApprovalStatus =
  | 'pending'
  | 'approved-once'
  | 'approved-session'
  | 'auto-allowed'
  | 'rejected'
  | 'budget-exceeded'
  | 'timed-out'
  | 'unavailable'
  | 'cancelled'

/** Final keyed Chat payload for one durable spend approval record. */
export interface HuaApprovalChatData {
  readonly targets?: ApprovalTargets
  readonly callId: string
  readonly action: string
  readonly target?: string
  readonly model?: string
  /** Submitted parameters that decided the price. */
  readonly spec?: SpendApprovalSpec
  readonly estimate: SpendApprovalEstimate
  /** Unix milliseconds. Present for cloud quotes. */
  readonly quoteExpiresAt?: number
  readonly sessionSpent?: SpendApprovalEstimate
  readonly quotaSource: SpendQuotaSource
  readonly budgetDecision: SpendBudgetDecision
  readonly userConclusion?: SpendUserConclusion
  readonly status: HuaApprovalStatus
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** Read-only spend approval record projected from `hua/approval` events. */
    'hua-approval': HuaApprovalChatData
  }
}

interface HuaApprovalState {
  readonly targets?: ApprovalTargets
  readonly callId: string
  readonly stage: 'request' | 'result'
  readonly action: string
  readonly target?: string
  readonly model?: string
  /** Submitted parameters that decided the price. */
  readonly spec?: SpendApprovalSpec
  readonly estimate: SpendApprovalEstimate
  /** Unix milliseconds. Present for cloud quotes. */
  readonly quoteExpiresAt?: number
  readonly sessionSpent?: SpendApprovalEstimate
  readonly quotaSource: SpendQuotaSource
  readonly budgetDecision: SpendBudgetDecision
  readonly userConclusion?: SpendUserConclusion
}

const SPEND_REASON_PATTERN =
  /^([^，]+?)(?:，目标\s+(.+?))?(?:，模型\s+(.+?))?(?:，规格\s+(.+?))?，估算\s+([0-9]+(?:\.[0-9]+)?)\s+([A-Za-z0-9_-]+)(?:，本会话已用\s+([0-9]+(?:\.[0-9]+)?)\s+([A-Za-z0-9_-]+))?，额度来源：(byok|cloud)。?$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function parseEstimate(value: unknown): SpendApprovalEstimate | null {
  if (!isRecord(value)) return null
  const amount = value.amount
  const currency = readNonEmptyString(value.currency)
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || !currency) {
    return null
  }
  return { amount, currency }
}

function parseSpec(value: unknown): SpendApprovalSpec | null {
  if (!isRecord(value)) return null
  const entries = Object.entries(value).flatMap(([name, item]) => typeof item === 'string' && item.trim() ? [[name, item] as const] : [])
  return entries.length > 0 && entries.length === Object.keys(value).length ? Object.fromEntries(entries) : null
}

function parseQuoteExpiry(value: unknown): number | null {
  return isRecord(value) && typeof value.expiresAt === 'number' && Number.isSafeInteger(value.expiresAt) && value.expiresAt > 0 ? value.expiresAt : null
}

// `@hua/policy` writes `name=value、name=value`. Several flow members can put more than one value after a name.
function parseSpecText(text: string): SpendApprovalSpec | null {
  const spec: Record<string, string> = {}
  let name: string | undefined
  for (const part of text.split('、')) {
    const split = part.indexOf('=')
    if (split > 0) {
      name = part.slice(0, split)
      spec[name] = part.slice(split + 1)
    } else if (name === undefined) {
      return null
    } else {
      spec[name] = `${spec[name] ?? ''}、${part}`
    }
  }
  return parseSpec(spec)
}

function parseQuotaSource(value: unknown): SpendQuotaSource | null {
  return value === 'byok' || value === 'cloud' ? value : null
}

function parseBudgetDecision(value: unknown): SpendBudgetDecision | null {
  return value === 'allow' || value === 'require_approval' || value === 'deny_budget' ? value : null
}

function parseUserConclusion(value: unknown): SpendUserConclusion | undefined | null {
  if (value === undefined) return undefined
  if (
    value === 'allowed-once'
    || value === 'allowed-session'
    || value === 'rejected'
    || value === 'cancelled'
    || value === 'unavailable'
    || value === 'timed-out'
  ) {
    return value
  }
  return null
}

/**
 * Validate and extract a durable `hua/approval` Session event payload.
 * @param raw - Untrusted event data from the Session log or live stream.
 * @returns Validated approval event data, or null when malformed.
 */
export function parseHuaApprovalEventData(raw: unknown): HuaApprovalEventData | null {
  if (!isRecord(raw)) return null
  const callId = readNonEmptyString(raw.callId)
  const stage = raw.stage === 'request' || raw.stage === 'result' ? raw.stage : null
  const action = readNonEmptyString(raw.action)
  const estimate = parseEstimate(raw.estimate)
  const sessionSpent = raw.sessionSpent === undefined ? undefined : parseEstimate(raw.sessionSpent)
  const spec = raw.spec === undefined ? undefined : parseSpec(raw.spec)
  const quoteExpiresAt = raw.quote === undefined ? undefined : parseQuoteExpiry(raw.quote)
  const quotaSource = parseQuotaSource(raw.quotaSource)
  const budgetDecision = parseBudgetDecision(raw.budgetDecision)
  const userConclusion = parseUserConclusion(raw.userConclusion)
  if (
    !callId
    || !stage
    || !action
    || !estimate
    || (raw.sessionSpent !== undefined && !sessionSpent)
    || spec === null
    || quoteExpiresAt === null
    || !quotaSource
    || !budgetDecision
    || userConclusion === null
  ) {
    return null
  }
  const targets = targetsSchema.safeParse(raw.targets)
  const target = readNonEmptyString(raw.target)
  const model = readNonEmptyString(raw.model)
  return {
    callId,
    stage,
    action,
    ...(targets.success ? { targets: targets.data } : {}),
    ...(target ? { target } : {}),
    ...(model ? { model } : {}),
    ...(spec ? { spec } : {}),
    estimate,
    ...(quoteExpiresAt === undefined ? {} : { quoteExpiresAt }),
    ...(sessionSpent ? { sessionSpent } : {}),
    quotaSource,
    budgetDecision,
    ...(userConclusion ? { userConclusion } : {}),
  }
}

/**
 * Parse the structured spend summary formatted by `@hua/policy` in `approval/request` reasons.
 * @param reason - Reason string carried by a pending approval request.
 * @returns Parsed action, optional target/model/spec/sessionSpent, estimate, and quota source, or null when unrelated.
 */
export function parseSpendApprovalReason(reason: string | undefined): ParsedSpendApprovalReason | null {
  if (!reason) return null
  const match = SPEND_REASON_PATTERN.exec(reason.trim())
  if (!match) return null
  const action = match[1]?.trim()
  const target = match[2]?.trim()
  const model = match[3]?.trim()
  const spec = match[4] === undefined ? undefined : parseSpecText(match[4])
  const amount = Number(match[5])
  const currency = match[6]?.trim()
  const spentAmountText = match[7]
  const spentCurrency = match[8]?.trim()
  const quotaSource = match[9] === 'byok' || match[9] === 'cloud' ? match[9] : null
  if (!action || spec === null || !Number.isFinite(amount) || amount < 0 || !currency || !quotaSource) {
    return null
  }
  let sessionSpent: SpendApprovalEstimate | undefined
  if (spentAmountText !== undefined || spentCurrency !== undefined) {
    const spentAmount = Number(spentAmountText)
    if (!Number.isFinite(spentAmount) || spentAmount < 0 || !spentCurrency) return null
    sessionSpent = { amount: spentAmount, currency: spentCurrency }
  }
  return {
    action,
    ...(target ? { target } : {}),
    ...(model ? { model } : {}),
    ...(spec ? { spec } : {}),
    estimate: { amount, currency },
    ...(sessionSpent ? { sessionSpent } : {}),
    quotaSource,
  }
}

/**
 * Format a numeric estimate with its currency code for display on approval cards.
 * @param estimate - Cost estimate containing amount and currency.
 * @returns Formatted amount string such as `USD 0.25` or `CNY 1.50`.
 */
export function formatApprovalEstimate(estimate: SpendApprovalEstimate): string {
  const fixed2 = estimate.amount.toFixed(2)
  const amountText = Number(fixed2) === estimate.amount
    ? fixed2
    : estimate.amount.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
  return `${estimate.currency} ${amountText}`
}

function isTurnEnded(location: ConversationLocation): boolean {
  if (location.kind !== 'step' && location.kind !== 'turn') return false
  return location.turn.end !== undefined
}

/**
 * Derive the display status for a durable `hua/approval` state.
 * @param state - Folded request/result fields from Session events.
 * @param turnEnded - Whether the enclosing turn has already ended.
 * @returns Normalized status for read-only approval presentation.
 */
export function deriveApprovalStatus(state: HuaApprovalState, turnEnded: boolean): HuaApprovalStatus {
  if (state.stage === 'request') {
    return turnEnded ? 'unavailable' : 'pending'
  }
  if (state.budgetDecision === 'deny_budget') {
    return 'budget-exceeded'
  }
  if (state.userConclusion === 'allowed-session') {
    return 'approved-session'
  }
  if (state.userConclusion === 'allowed-once') {
    return 'approved-once'
  }
  if (state.userConclusion === 'rejected') {
    return 'rejected'
  }
  if (state.userConclusion === 'cancelled') {
    return 'cancelled'
  }
  if (state.userConclusion === 'timed-out') {
    return 'timed-out'
  }
  if (state.userConclusion === 'unavailable') {
    return 'unavailable'
  }
  if (state.budgetDecision === 'allow') {
    return 'auto-allowed'
  }
  return 'unavailable'
}

function projectApproval(
  context: ConversationNodeContext<HuaApprovalState>,
  location: ConversationLocation,
): HuaApprovalChatData {
  const state = context.state as HuaApprovalState
  return {
    callId: state.callId,
    action: state.action,
    ...(state.targets && { targets: state.targets }),
    ...(state.target ? { target: state.target } : {}),
    ...(state.model ? { model: state.model } : {}),
    ...(state.spec ? { spec: state.spec } : {}),
    estimate: state.estimate,
    ...(state.quoteExpiresAt === undefined ? {} : { quoteExpiresAt: state.quoteExpiresAt }),
    ...(state.sessionSpent ? { sessionSpent: state.sessionSpent } : {}),
    quotaSource: state.quotaSource,
    budgetDecision: state.budgetDecision,
    ...(state.userConclusion ? { userConclusion: state.userConclusion } : {}),
    status: deriveApprovalStatus(state, isTurnEnded(location)),
  }
}

function readHuaApprovalEvent(event: { readonly type: string; readonly data?: unknown }): HuaApprovalEventData | null {
  if (event.type !== 'hua/approval') return null
  return parseHuaApprovalEventData(event.data)
}

/** Durable `hua/approval` event family folded by `callId` into one read-only Chat node. */
export const huaApprovalDefinition: ConversationNodeDefinition<HuaApprovalState> = {
  kind: 'hua-approval',
  target: 'chat',
  match(event) {
    const parsed = readHuaApprovalEvent(event)
    if (!parsed) return null
    return {
      id: parsed.callId,
      role: parsed.stage === 'request' ? 'start' : 'update',
    }
  },
  start(_context, match) {
    const parsed = readHuaApprovalEvent(match.event)
    if (!parsed) {
      throw new Error('hua-approval start requires valid hua/approval event data')
    }
    return parsed
  },
  update(context, match) {
    const parsed = readHuaApprovalEvent(match.event)
    if (!parsed) return context.state
    return {
      ...context.state,
      ...parsed,
      ...(parsed.target ?? context.state.target ? { target: parsed.target ?? context.state.target } : {}),
      ...(parsed.model ?? context.state.model ? { model: parsed.model ?? context.state.model } : {}),
      ...(parsed.sessionSpent ?? context.state.sessionSpent
        ? { sessionSpent: parsed.sessionSpent ?? context.state.sessionSpent }
        : {}),
    }
  },
  buildViewNode(context): ChatConversationViewNode | null {
    if (context.start === undefined) return null
    const data = projectApproval(context, context.start.location)
    return {
      key: context.key,
      kind: 'hua-approval',
      id: context.id,
      target: 'chat',
      anchorSeq: context.start.event.seq,
      location: context.start.location,
      visibility: 'visible',
      data,
    }
  },
}
