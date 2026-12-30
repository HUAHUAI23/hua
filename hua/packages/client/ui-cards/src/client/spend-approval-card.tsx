/** Interactive spend approval composer card and read-only Session history card. */
import { VideoPoster } from '@hua/ui-kit/client'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  formatApprovalEstimate,
  type ApprovalTargets,
  type HuaApprovalChatData,
  type HuaApprovalStatus,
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
export interface SpendApprovalCardProps extends TargetProps {
  readonly requestKey: string
  readonly callId?: string
  readonly action: string
  readonly model?: string
  readonly spec?: SpendApprovalSpec
  readonly estimate?: SpendApprovalEstimate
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

/** Localized tool labels shared by approval cards and conversation progress. */
export const ACTION_LABEL_KEYS: Readonly<Record<string, CanvasCardsLocaleKey>> = {
  generate_image: 'approvalActionGenerateImage',
  retry_task: 'approvalRetry',
  generate_asset_images: 'approvalAssetImages',
  run_downstream: 'approvalDownstream',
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
 * @returns Matched approval handle, or null to delegate.
 */
export function matchHuaSpendApproval(
  pendingInteraction: ComposerChainProps['pendingInteraction'],
  lookupDurableApproval?: HuaApprovalRecordLookup,
): MatchedSpendApproval | null {
  if (!isPendingApprovalLike(pendingInteraction)) return null
  const callId = pendingInteraction.callId?.trim()
  if (!callId) return null
  // The transport shares tool and call IDs with other approvals. Only check the
  // fixed policy markers here. All user content comes from the session record.
  const { toolName, reason } = pendingInteraction
  if (!reason?.startsWith(`${toolName}，`) || !reason.includes('，估算 ')
    || !(reason.endsWith('，额度来源：byok。') || reason.endsWith('，额度来源：cloud。'))) return null
  const durable = lookupDurableApproval?.(pendingInteraction.sessionId, callId)
  if (durable && (durable.status !== 'pending' || durable.action !== toolName)) return null
  return { approval: pendingInteraction }
}

function resolveActionLabel(action: string, t: PropsLocale<'huaCards'>['t']): string {
  const key = ACTION_LABEL_KEYS[action]
  return Object.hasOwn(ACTION_LABEL_KEYS, action) && key ? t(key) : t('approvalTitle')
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

interface TargetProps {
  readonly targets?: ApprovalTargets | undefined
  readonly locate?: ((canvasId: ApprovalTargets['canvasId'], nodeId: NonNullable<ApprovalTargets['nodes'][number]['nodeId']>) => Promise<boolean>) | undefined
}

const internalName = /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|\bsh_\w+\b|^(?:text_to_video|first_frame|first_last_frame|reference_images)$/iu

function displayName(name: string, ordinal?: number) {
  return ordinal ? `${name} (${ordinal})` : name
}

function TargetThumbnail({ node }: { node: ApprovalTargets['nodes'][number] }) {
  const [failed, setFailed] = useState(false)
  const media = node.thumbnail
  if (media?.video) {
    const original = '/hua/media/' + media.mediaId
    return <VideoPoster className={css.targetThumb} src={original + '?v=poster'} original={original} />
  }
  if (media && !failed) {
    return <img className={css.targetThumb} alt="" loading="lazy" onError={() => { setFailed(true) }}
      src={`/hua/media/${media.mediaId}?v=thumb&rev=1`} />
  }
  return <svg className={css.targetThumb} aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5">
    <rect x="6" y="8" width="20" height="16" rx="3" />
    {node.video ? <path d="M14 12l6 4-6 4z" /> : <><circle cx="12" cy="13" r="1.5" /><path d="M7 22l6-5 3 2 5-5 5 5" /></>}
  </svg>
}

function TargetList({ targets, locate, t }: TargetProps & { targets: ApprovalTargets; t: ApprovalMetaProps['t'] }) {
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  async function navigate(nodeId: NonNullable<ApprovalTargets['nodes'][number]['nodeId']>) {
    if (!locate || pending) return
    setPending(true)
    try {
      setFailed(!await locate(targets.canvasId, nodeId))
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }
  return <div className={css.targetList}>
    <dt>{displayName(internalName.test(targets.title) ? t('approvalCanvas') : targets.title, targets.ordinal)}</dt>
    {targets.nodes.map((node, index) => {
      const { nodeId } = node
      const shot = t('shotNumber', { n: index + 1 })
      const suffix = / (?:首帧|first frame)$/iu.test(node.name) ? ' · ' + t('approvalFirstFrame') : ''
      const name = internalName.test(node.name) ? shot + suffix : displayName(node.name, node.ordinal)
      const settings = node.settings
      const frame = (value?: string) => !value || value === 'auto' || value === 'adaptive' ? t('approvalAutomatic') : value
      const details = settings && [
        settings.model, frame(settings.resolution), frame(settings.ratio),
        node.video && (settings.duration ? t('approvalDuration').replace('{seconds}', String(settings.duration)) : t('approvalAutomatic')),
        settings.count > 1 && `× ${settings.count}`,
      ].filter(Boolean).join(' · ')
      const content = <><TargetThumbnail node={node} /><span><span>{name}</span>{details && <><br />{details}</>}</span></>
      return <dd key={nodeId ?? name}>
        {nodeId && locate
          ? <button type="button" className={css.targetLink} disabled={pending}
            onClick={() => { void navigate(nodeId) }}>{content}<small>{t('locate')}</small></button>
          : <span className={css.targetLink}>{content}</span>}
      </dd>
    })}
    {failed && <dd role="status">{t('unavailable')}</dd>}
  </div>
}

interface ApprovalMetaProps extends TargetProps {
  readonly action: string
  readonly target?: string | undefined
  readonly model?: string | undefined
  readonly spec?: SpendApprovalSpec | undefined
  readonly estimate?: SpendApprovalEstimate | undefined
  readonly sessionSpent?: SpendApprovalEstimate | undefined
  readonly quotaSource?: SpendQuotaSource | undefined
  readonly t: PropsLocale<'huaCards'>['t']
}

function ApprovalDetails({ action, target, targets, locate, model, spec, estimate, sessionSpent, quotaSource, t }: ApprovalMetaProps) {
  const settings = targets?.nodes.length === 1 ? targets.nodes[0]?.settings : undefined
  const remaining = spec && Object.fromEntries(Object.entries(spec).filter(([key, value]) => {
    if (!settings) return true
    if (['size', 'imageSize', 'resolution'].includes(key)) return value !== settings.resolution
    if (['ratio', 'aspectRatio'].includes(key)) return value !== settings.ratio
    return true
  }))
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
      {targets ? <TargetList targets={targets} locate={locate} t={t} /> : target && !internalName.test(target) && (
        <div className={css.approvalField}>
          <dt>{t('approvalFieldTarget')}</dt>
          <dd>{target}</dd>
        </div>
      )}
      {model !== undefined && model !== settings?.model && (
        <div className={css.approvalField}>
          <dt>{t('approvalFieldModel')}</dt>
          <dd>{model}</dd>
        </div>
      )}
      {remaining && Object.keys(remaining).length > 0 && (
        <div className={css.approvalField}>
          <dt>{t('approvalFieldSpec')}</dt>
          <dd>{formatSpec(remaining, t)}</dd>
        </div>
      )}
      <div className={css.approvalField}>
        <dt>{t('approvalFieldEstimate')}</dt>
        <dd className={css.approvalCost}>{estimate?.currency === 'UNPRICED' ? t('priceUnknown') : estimateText}</dd>
      </div>
      {sessionSpent !== undefined && sessionSpent.currency !== 'UNPRICED' && (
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
  return <div className={css.approvalDock}><SpendApprovalFlow key={props.requestKey} {...props} /></div>
}

function SpendApprovalFlow({
  requestKey,
  callId,
  action,
  targets,
  locate,
  model,
  spec,
  estimate,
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
  const disabled = !interactive || submitting !== null
  const ready = targets !== undefined

  const submit = useCallback((kind: ApprovalActionKind, send: () => Promise<void>): void => {
    if (waitingRef.current || !interactive || (kind !== 'reject' && !ready)) return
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
  }, [canAnswer, interactive, ready, t])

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
      aria-busy={submitting !== null || (interactive && !ready)}
      onKeyDown={handleKeyDown}
    >
      <header className={css.approvalHeader}>
        <div className={css.approvalTitleGroup}>
          <strong>{t('approvalTitle')}</strong>
          <span className={`${css.approvalBadge} ${statusTone(effectiveStatus)}`}>
            {t(INTERACTIVE_STATUS_KEYS[effectiveStatus])}
          </span>
        </div>
        <small>{t('agent')}</small>
      </header>
      <ApprovalDetails
        action={action}
        targets={targets}
        locate={locate}
        model={model}
        spec={spec}
        estimate={estimate}
        sessionSpent={sessionSpent}
        quotaSource={quotaSource}
        t={t}
      />
      {interactive && !ready && <p role="status" className={css.approvalNote}>{t('approvalTargetsPending')}</p>}
      {errorMessage !== null && <p role="alert" className={css.approvalError}>{errorMessage}</p>}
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
        {onAllowSession !== undefined && (
          <button
            type="button"
            className={css.approvalSessionBtn}
            disabled={disabled || !ready}
            onClick={() => { submit('allow-session', onAllowSession) }}
          >
            {submitting === 'allow-session' ? t('approvalSubmitting') : t('approvalAllowSession')}
          </button>
        )}
        <button
          type="button"
          className={css.approvalOnceBtn}
          disabled={disabled || !ready}
          onClick={() => { submit('allow-once', onAllowOnce) }}
        >
          {submitting === 'allow-once' ? t('approvalSubmitting') : t('approvalAllowOnce')}
        </button>
      </footer>
    </section>
  )
}

type SpendApprovalComposerProps =
  PropsRuntime<'conversation.composer'>
  & PropsLocale<'huaCards'>
  & { matched: MatchedSpendApproval } & TargetProps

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
export function SpendApprovalComposer({ matched, useChat, t, locate }: SpendApprovalComposerProps) {
  const { approval } = matched
  const durable = useChat((snapshot): HuaApprovalChatData | undefined => {
    if (approval.callId === undefined) return undefined
    for (const node of snapshot.nodes.values()) {
      if (node.kind === 'hua-approval') {
        const approvalNode = node as ChatNode<'hua-approval'>
        if (approvalNode.data.callId === approval.callId && approvalNode.data.action === approval.toolName) {
          return approvalNode.data
        }
      }
    }
    return undefined
  })

  const { model, spec, estimate, sessionSpent, quotaSource } = durable ?? {}
  const derivedStatus = durable ? mapDurableStatus(durable.status) : 'pending'

  const canAnswer = useCallback(() => approval.answerable, [approval])
  const onAllowOnce = useCallback(() => approval.answer('allowed-once'), [approval])
  const onAllowSession = useCallback(() => approval.answer('allowed-session'), [approval])
  const onReject = useCallback(() => approval.answer('rejected'), [approval])

  return (
    <SpendApprovalCard
      requestKey={approval.key}
      {...(approval.callId ? { callId: approval.callId } : {})}
      action={approval.toolName}
      targets={durable?.targets}
      locate={locate}
      {...(model ? { model } : {})}
      {...(spec ? { spec } : {})}
      {...(estimate ? { estimate } : {})}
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
  PropsRuntime<'conversation.chat.node', 'hua-approval'> & TargetProps
  & PropsLocale<'huaCards'>

/**
 * Render a durable `hua/approval` Chat node as a read-only conclusion card in Session history.
 * @param props - Projected `hua-approval` Chat node and locale binding.
 * @returns Read-only spend approval card.
 */
export function HuaApprovalHistoryCard({ node, t, locate }: ApprovalHistoryNodeProps) {
  return <SpendApprovalHistoryView data={node.data} locate={locate} t={t} />
}

/**
 * Pure presentational view for a read-only spend approval record.
 * @param props - Projected approval data and locale binding.
 * @returns Read-only approval conclusion card without approval controls.
 */
export function SpendApprovalHistoryView({
  data,
  t,
  locate,
}: TargetProps & {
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
        <small>{t('agent')}</small>
      </header>
      <ApprovalDetails
        action={data.action}
        target={data.target}
        targets={data.targets}
        locate={locate}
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
