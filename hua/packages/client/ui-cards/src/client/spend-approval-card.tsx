/** Interactive spend approval composer card and read-only Session history card. */
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  formatApprovalEstimate,
  parseSpendApprovalReason,
  type HuaApprovalChatData,
  type HuaApprovalStatus,
  type ParsedSpendApprovalReason,
  type SpendApprovalEstimate,
  type SpendApprovalSpec,
  type SpendQuotaSource,
} from './approval-definition.ts'
import { formatCredits, formatSpec } from './cost.ts'
import type { CanvasCardsLocaleKey } from './locales.ts'
import css from './cards.module.css'

/** Structural contract satisfied by harness `PendingApproval` instances. */
export interface PendingApprovalLike {
  readonly kind: 'approval'
  readonly key: string
  readonly sessionId: string
  readonly toolName: string
  readonly callId?: string
  readonly reason?: string
  readonly answerable: boolean
  readonly result?: Promise<unknown>
  answer(outcome: 'allowed-once' | 'allowed-session' | 'rejected'): Promise<void>
}

/** Matched payload passed from the `conversation.composer` chain selector. */
export interface MatchedSpendApproval {
  readonly approval: PendingApprovalLike
  readonly parsedReason: ParsedSpendApprovalReason | null
}

/** Interactive status shown by {@link SpendApprovalCard}. */
export type InteractiveApprovalStatus =
  | 'pending'
  | 'approved-once'
  | 'approved-session'
  | 'rejected'
  | 'timed-out'
  | 'unavailable'

/** Props for the standalone interactive spend approval card. */
export interface SpendApprovalCardProps {
  readonly requestKey: string
  readonly callId?: string
  readonly action: string
  readonly target?: string
  readonly model?: string
  readonly spec?: SpendApprovalSpec
  readonly estimate?: SpendApprovalEstimate
  /** Unix milliseconds after which the Host rejects this quote. */
  readonly quoteExpiresAt?: number
  readonly sessionSpent?: SpendApprovalEstimate
  readonly quotaSource?: SpendQuotaSource
  readonly status?: InteractiveApprovalStatus
  readonly canAnswer: () => boolean
  readonly onAllowOnce: () => Promise<void>
  readonly onAllowSession?: () => Promise<void>
  readonly onReject: () => Promise<void>
  readonly t: PropsLocale<'huaCards'>['t']
}

type ApprovalActionKind = 'allow-once' | 'allow-session' | 'reject'

const ACTION_LABEL_KEYS: Readonly<Record<string, CanvasCardsLocaleKey>> = {
  generate_image: 'approvalActionGenerateImage',
  generate_video: 'approvalActionGenerateVideo',
  flow_run: 'approvalActionFlowRun',
  flow_run_group: 'approvalActionFlowRunGroup',
  chain_run: 'approvalActionChainRun',
  playbook_run: 'approvalActionPlaybookRun',
}

const HISTORY_STATUS_KEYS: Readonly<Record<HuaApprovalStatus, CanvasCardsLocaleKey>> = {
  pending: 'approvalStatusPending',
  'approved-once': 'approvalStatusApprovedOnce',
  'approved-session': 'approvalStatusApprovedSession',
  'auto-allowed': 'approvalStatusAutoAllowed',
  rejected: 'approvalStatusRejected',
  'budget-exceeded': 'approvalStatusBudgetExceeded',
  'timed-out': 'approvalStatusTimedOut',
  unavailable: 'approvalStatusUnavailable',
  cancelled: 'approvalStatusCancelled',
}

const HISTORY_NOTE_KEYS: Readonly<Record<HuaApprovalStatus, CanvasCardsLocaleKey>> = {
  pending: 'approvalNotePending',
  'approved-once': 'approvalNoteApprovedOnce',
  'approved-session': 'approvalNoteApprovedSession',
  'auto-allowed': 'approvalNoteAutoAllowed',
  rejected: 'approvalNoteRejected',
  'budget-exceeded': 'approvalNoteBudgetExceeded',
  'timed-out': 'approvalNoteTimedOut',
  unavailable: 'approvalNoteUnavailable',
  cancelled: 'approvalNoteCancelled',
}

const INTERACTIVE_STATUS_KEYS: Readonly<Record<InteractiveApprovalStatus, CanvasCardsLocaleKey>> = {
  pending: 'approvalStatusPending',
  'approved-once': 'approvalStatusApprovedOnce',
  'approved-session': 'approvalStatusApprovedSession',
  rejected: 'approvalStatusRejected',
  'timed-out': 'approvalStatusTimedOut',
  unavailable: 'approvalStatusUnavailable',
}

function isPendingApprovalLike(value: unknown): value is PendingApprovalLike {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<PendingApprovalLike>
  return candidate.kind === 'approval'
    && typeof candidate.key === 'string'
    && typeof candidate.sessionId === 'string'
    && typeof candidate.toolName === 'string'
    && typeof candidate.answer === 'function'
}

/** Optional lookup returning the current projected `hua-approval` record for one call. */
export type HuaApprovalRecordLookup = (sessionId: string, callId: string) => HuaApprovalChatData | undefined

/**
 * Match a harness `PendingApproval` only when it correlates with an active Hua spend approval request.
 * Unrelated approvals for the same tool name or already-settled calls delegate back to the default panel.
 * @param pendingInteraction - Active pending interaction from `conversation.composer`.
 * @param lookupDurableApproval - Optional lookup for the session's projected `hua-approval` record.
 * @returns Matched approval handle and parsed spend reason, or null to delegate.
 */
export function matchHuaSpendApproval(
  pendingInteraction: ComposerChainProps['pendingInteraction'],
  lookupDurableApproval?: HuaApprovalRecordLookup,
): MatchedSpendApproval | null {
  if (!isPendingApprovalLike(pendingInteraction)) return null
  const callId = pendingInteraction.callId?.trim()
  if (!callId) return null
  const parsedReason = parseSpendApprovalReason(pendingInteraction.reason)
  if (!parsedReason || parsedReason.action !== pendingInteraction.toolName) return null
  const durable = lookupDurableApproval?.(pendingInteraction.sessionId, callId)
  if (durable && durable.status !== 'pending') return null
  return { approval: pendingInteraction, parsedReason }
}

function resolveActionLabel(action: string, t: PropsLocale<'huaCards'>['t']): string {
  const key = ACTION_LABEL_KEYS[action]
  return key ? t(key) : action
}

function statusTone(status: HuaApprovalStatus | InteractiveApprovalStatus): string {
  switch (status) {
    case 'approved-once':
    case 'approved-session':
    case 'auto-allowed':
      return css.approvalBadgeApproved ?? ''
    case 'rejected':
    case 'budget-exceeded':
      return css.approvalBadgeRejected ?? ''
    case 'timed-out':
    case 'unavailable':
    case 'cancelled':
      return css.approvalBadgeTimeout ?? ''
    case 'pending':
      return css.approvalBadgePending ?? ''
  }
}

interface ApprovalMetaProps {
  readonly action: string
  readonly target?: string | undefined
  readonly model?: string | undefined
  readonly spec?: SpendApprovalSpec | undefined
  readonly estimate?: SpendApprovalEstimate | undefined
  readonly quoteExpiresAt?: number | undefined
  readonly sessionSpent?: SpendApprovalEstimate | undefined
  readonly quotaSource?: SpendQuotaSource | undefined
  readonly t: PropsLocale<'huaCards'>['t']
}

function ApprovalDetails({ action, target, model, spec, estimate, quoteExpiresAt, sessionSpent, quotaSource, t }: ApprovalMetaProps) {
  const sourceLabel = quotaSource === 'cloud' ? t('sourceCloud') : quotaSource === 'byok' ? t('sourceByok') : undefined
  const estimateText = estimate
    ? formatCredits(estimate, t) ?? (quotaSource === 'cloud'
      ? t('approvalEstimateCloud').replace('{amount}', formatApprovalEstimate(estimate))
      : quotaSource === 'byok'
        ? t('approvalEstimateByok').replace('{amount}', formatApprovalEstimate(estimate))
        : t('estimateLabel').replace('{amount}', formatApprovalEstimate(estimate)))
    : t('approvalEstimateUnknown')

  return (
    <dl className={css.approvalGrid}>
      <div className={css.approvalField}>
        <dt>{t('approvalFieldAction')}</dt>
        <dd>{resolveActionLabel(action, t)}</dd>
      </div>
      {target !== undefined && (
        <div className={css.approvalField}>
          <dt>{t('approvalFieldTarget')}</dt>
          <dd>{target}</dd>
        </div>
      )}
      {model !== undefined && (
        <div className={css.approvalField}>
          <dt>{t('approvalFieldModel')}</dt>
          <dd>{model}</dd>
        </div>
      )}
      {spec !== undefined && (
        <div className={css.approvalField}>
          <dt>{t('approvalFieldSpec')}</dt>
          <dd>{formatSpec(spec, t)}</dd>
        </div>
      )}
      <div className={css.approvalField}>
        <dt>{t('approvalFieldEstimate')}</dt>
        <dd className={css.approvalCost}>{estimateText}</dd>
      </div>
      {quoteExpiresAt !== undefined && (
        <div className={css.approvalField}>
          <dt>{t('approvalFieldQuoteExpiry')}</dt>
          <dd>{new Date(quoteExpiresAt).toLocaleTimeString()}</dd>
        </div>
      )}
      {sessionSpent !== undefined && (
        <div className={css.approvalField}>
          <dt>{t('approvalFieldSessionSpent')}</dt>
          <dd className={css.approvalCost}>{formatCredits(sessionSpent, t) ?? formatApprovalEstimate(sessionSpent)}</dd>
        </div>
      )}
      {sourceLabel !== undefined && (
        <div className={css.approvalField}>
          <dt>{t('approvalFieldSource')}</dt>
          <dd><span className={css.refBadge}>{sourceLabel}</span></dd>
        </div>
      )}
    </dl>
  )
}

/**
 * Interactive spend approval card with Allow once, Allow in this session, and Reject controls.
 * @param props - Spend metadata, lifecycle status, decision callbacks, and locale binding.
 * @returns Interactive spend approval card reset per requestKey.
 */
export function SpendApprovalCard(props: SpendApprovalCardProps) {
  return <SpendApprovalFlow key={props.requestKey} {...props} />
}

// Advisory only. The Host checks the quote against its own clock when the answer arrives.
function useQuoteExpired(expiresAt: number | undefined): boolean {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (expiresAt === undefined || now >= expiresAt) return
    const timer = setTimeout(() => { setNow(Date.now()) }, Math.min(Math.max(expiresAt - Date.now(), 0), 2_147_483_647))
    return () => { clearTimeout(timer) }
  }, [expiresAt, now])
  return expiresAt !== undefined && now >= expiresAt
}

function SpendApprovalFlow({
  requestKey,
  callId,
  action,
  target,
  model,
  spec,
  estimate,
  quoteExpiresAt,
  sessionSpent,
  quotaSource,
  status = 'pending',
  canAnswer,
  onAllowOnce,
  onAllowSession,
  onReject,
  t,
}: SpendApprovalCardProps) {
  const [submitting, setSubmitting] = useState<ApprovalActionKind | null>(null)
  const [localStatus, setLocalStatus] = useState<InteractiveApprovalStatus | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const waitingRef = useRef(false)
  const activeRef = useRef(true)

  useEffect(() => {
    activeRef.current = true
    return () => { activeRef.current = false }
  }, [])

  const effectiveStatus: InteractiveApprovalStatus = status !== 'pending'
    ? status
    : localStatus ?? 'pending'
  const interactive = effectiveStatus === 'pending'
  const quoteExpired = useQuoteExpired(quoteExpiresAt)
  const disabled = !interactive || submitting !== null

  const submit = useCallback((kind: ApprovalActionKind, send: () => Promise<void>): void => {
    if (waitingRef.current || !interactive) return
    if (!canAnswer()) {
      setLocalStatus('unavailable')
      return
    }
    waitingRef.current = true
    setSubmitting(kind)
    setErrorMessage(null)
    void send().then(() => {
      if (!activeRef.current) return
      setSubmitting(null)
      setLocalStatus(
        kind === 'allow-session'
          ? 'approved-session'
          : kind === 'allow-once'
            ? 'approved-once'
            : 'rejected',
      )
    }).catch(() => {
      if (!activeRef.current) return
      waitingRef.current = false
      setSubmitting(null)
      if (!canAnswer()) {
        setLocalStatus('unavailable')
        return
      }
      setErrorMessage(t(kind === 'allow-session' ? 'approvalSessionGrantFailed' : 'approvalSubmitFailed'))
    })
  }, [canAnswer, interactive, t])

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (disabled || event.defaultPrevented || event.repeat) return
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const targetElement = event.target as Element
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      submit('reject', onReject)
      return
    }
    if (event.key === 'Enter' && targetElement.closest('button, a[href], [role="button"]') === null) {
      event.preventDefault()
      event.stopPropagation()
      submit('allow-once', onAllowOnce)
    }
  }

  return (
    <section
      className={`${css.card} ${css.approvalCard}`}
      data-approval-card="interactive"
      data-approval-key={requestKey}
      data-approval-status={effectiveStatus}
      {...(callId ? { 'data-call-id': callId } : {})}
      aria-busy={submitting !== null}
      onKeyDown={handleKeyDown}
    >
      <header className={css.approvalHeader}>
        <div className={css.approvalTitleGroup}>
          <strong>{t('approvalTitle')}</strong>
          <span className={`${css.approvalBadge} ${statusTone(effectiveStatus)}`}>
            {t(INTERACTIVE_STATUS_KEYS[effectiveStatus])}
          </span>
        </div>
        <small title={callId}>{t('agent')}</small>
      </header>
      <ApprovalDetails
        action={action}
        target={target}
        model={model}
        spec={spec}
        estimate={estimate}
        quoteExpiresAt={quoteExpiresAt}
        sessionSpent={sessionSpent}
        quotaSource={quotaSource}
        t={t}
      />
      {errorMessage !== null && <p role="alert" className={css.approvalError}>{errorMessage}</p>}
      {interactive && quoteExpired && (
        <p role="status" className={css.approvalNote}>{t('approvalQuoteExpired')}</p>
      )}
      {effectiveStatus === 'timed-out' && (
        <p role="status" className={css.approvalNote}>{t('approvalNoteTimedOut')}</p>
      )}
      {effectiveStatus === 'unavailable' && (
        <p role="status" className={css.approvalNote}>{t('approvalNoteUnavailable')}</p>
      )}
      <footer className={css.approvalActions}>
        <button
          type="button"
          className={css.approvalRejectBtn}
          disabled={disabled}
          onClick={() => { submit('reject', onReject) }}
        >
          {submitting === 'reject' ? t('approvalSubmitting') : t('approvalReject')}
        </button>
        <button
          type="button"
          className={css.approvalOnceBtn}
          disabled={disabled}
          onClick={() => { submit('allow-once', onAllowOnce) }}
        >
          {submitting === 'allow-once' ? t('approvalSubmitting') : t('approvalAllowOnce')}
        </button>
        {onAllowSession !== undefined && (
          <button
            type="button"
            className={css.approvalSessionBtn}
            disabled={disabled}
            onClick={() => { submit('allow-session', onAllowSession) }}
          >
            {submitting === 'allow-session' ? t('approvalSubmitting') : t('approvalAllowSession')}
          </button>
        )}
      </footer>
    </section>
  )
}

type SpendApprovalComposerProps =
  PropsRuntime<'conversation.composer'>
  & PropsLocale<'huaCards'>
  & { matched: MatchedSpendApproval }

function mapDurableStatus(status: HuaApprovalStatus): InteractiveApprovalStatus {
  switch (status) {
    case 'pending':
      return 'pending'
    case 'approved-once':
    case 'auto-allowed':
      return 'approved-once'
    case 'approved-session':
      return 'approved-session'
    case 'rejected':
    case 'budget-exceeded':
      return 'rejected'
    case 'timed-out':
      return 'timed-out'
    case 'unavailable':
    case 'cancelled':
      return 'unavailable'
  }
}

/**
 * Composer takeover adapter for Hua spend approvals over harness `approval/request`.
 * @param props - Matched pending approval, Chat state selector, and locale binding.
 * @returns Interactive spend approval card.
 */
export function SpendApprovalComposer({ matched, useChat, t }: SpendApprovalComposerProps) {
  const { approval, parsedReason } = matched
  const durable = useChat((snapshot): HuaApprovalChatData | undefined => {
    if (approval.callId === undefined) return undefined
    for (const node of snapshot.nodes.values()) {
      if (node.kind === 'hua-approval') {
        const approvalNode = node as ChatNode<'hua-approval'>
        if (approvalNode.data.callId === approval.callId) {
          return approvalNode.data
        }
      }
    }
    return undefined
  })

  const action = durable?.action ?? parsedReason?.action ?? approval.toolName
  const target = durable?.target ?? parsedReason?.target
  const model = durable?.model ?? parsedReason?.model
  const spec = durable?.spec ?? parsedReason?.spec
  const estimate = durable?.estimate ?? parsedReason?.estimate
  const quoteExpiresAt = durable?.quoteExpiresAt
  const sessionSpent = durable?.sessionSpent ?? parsedReason?.sessionSpent
  const quotaSource = durable?.quotaSource ?? parsedReason?.quotaSource
  const derivedStatus = durable ? mapDurableStatus(durable.status) : 'pending'

  const canAnswer = useCallback(() => approval.answerable, [approval])
  const onAllowOnce = useCallback(() => approval.answer('allowed-once'), [approval])
  const onAllowSession = useCallback(() => approval.answer('allowed-session'), [approval])
  const onReject = useCallback(() => approval.answer('rejected'), [approval])

  return (
    <SpendApprovalCard
      requestKey={approval.key}
      {...(approval.callId ? { callId: approval.callId } : {})}
      action={action}
      {...(target ? { target } : {})}
      {...(model ? { model } : {})}
      {...(spec ? { spec } : {})}
      {...(estimate ? { estimate } : {})}
      {...(quoteExpiresAt === undefined ? {} : { quoteExpiresAt })}
      {...(sessionSpent ? { sessionSpent } : {})}
      {...(quotaSource ? { quotaSource } : {})}
      status={derivedStatus}
      canAnswer={canAnswer}
      onAllowOnce={onAllowOnce}
      onAllowSession={onAllowSession}
      onReject={onReject}
      t={t}
    />
  )
}

type ApprovalHistoryNodeProps =
  PropsRuntime<'conversation.chat.node', 'hua-approval'>
  & PropsLocale<'huaCards'>

/**
 * Render a durable `hua/approval` Chat node as a read-only conclusion card in Session history.
 * @param props - Projected `hua-approval` Chat node and locale binding.
 * @returns Read-only spend approval card.
 */
export function HuaApprovalHistoryCard({ node, t }: ApprovalHistoryNodeProps) {
  return <SpendApprovalHistoryView data={node.data} t={t} />
}

/**
 * Pure presentational view for a read-only spend approval record.
 * @param props - Projected approval data and locale binding.
 * @returns Read-only approval conclusion card without interactive controls.
 */
export function SpendApprovalHistoryView({
  data,
  t,
}: {
  readonly data: HuaApprovalChatData
  readonly t: PropsLocale<'huaCards'>['t']
}) {
  return (
    <section
      className={`${css.card} ${css.approvalCard} ${css.approvalHistory}`}
      data-approval-card="history"
      data-approval-status={data.status}
      data-call-id={data.callId}
    >
      <header className={css.approvalHeader}>
        <div className={css.approvalTitleGroup}>
          <strong>{t('approvalHistoryTitle')}</strong>
          <span className={`${css.approvalBadge} ${statusTone(data.status)}`}>
            {t(HISTORY_STATUS_KEYS[data.status])}
          </span>
        </div>
        <small title={data.callId}>{t('agent')}</small>
      </header>
      <ApprovalDetails
        action={data.action}
        target={data.target}
        model={data.model}
        spec={data.spec}
        estimate={data.estimate}
        sessionSpent={data.sessionSpent}
        quotaSource={data.quotaSource}
        t={t}
      />
      <footer className={css.approvalHistoryFooter}>
        <small role="status">{t(HISTORY_NOTE_KEYS[data.status])}</small>
      </footer>
    </section>
  )
}
