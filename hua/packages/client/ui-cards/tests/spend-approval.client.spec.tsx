// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import * as policy from '@hua/policy'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { CardTasksRemote } from '../src/index.ts'
import {
  deriveApprovalStatus,
  formatApprovalEstimate,
  parseHuaApprovalEventData,
  parseSpendApprovalReason,
  type HuaApprovalChatData,
} from '../src/client/approval-definition.ts'
import { en, zh } from '../src/client/locales.ts'
import {
  matchHuaSpendApproval,
  SpendApprovalCard,
  SpendApprovalComposer,
  SpendApprovalHistoryView,
  type PendingApprovalLike,
  type SpendApprovalActions,
} from '../src/client/spend-approval-card.tsx'
import type { CardSpendApprovalStatus } from '../src/types.ts'

afterEach(cleanup)

function createLocale(language: 'en' | 'zh' = 'en') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaCards', { en, zh }), 'test: spend approval dictionaries')
  locale.setLocale(language)
  return locale.bind('huaCards')
}

describe('approval-definition parsers', () => {
  it('validates durable hua/approval payloads and rejects malformed records', () => {
    expect(parseHuaApprovalEventData({
      callId: 'call-1',
      stage: 'request',
      action: 'generate_image',
      target: 'Shot 1 · Hero Frame',
      model: 'GPT Image 1',
      estimate: { amount: 0.25, currency: 'USD' },
      quotaSource: 'byok',
      budgetDecision: 'require_approval',
    })).toEqual({
      callId: 'call-1',
      stage: 'request',
      action: 'generate_image',
      target: 'Shot 1 · Hero Frame',
      model: 'GPT Image 1',
      estimate: { amount: 0.25, currency: 'USD' },
      quotaSource: 'byok',
      budgetDecision: 'require_approval',
    })

    expect(parseHuaApprovalEventData({
      callId: 'call-2',
      stage: 'result',
      action: 'generate_image',
      estimate: { amount: -1, currency: 'USD' },
      quotaSource: 'byok',
      budgetDecision: 'require_approval',
    })).toBeNull()

    expect(parseHuaApprovalEventData({
      callId: 'call-3',
      stage: 'result',
      action: 'generate_image',
      estimate: { amount: 0.1, currency: 'USD' },
      quotaSource: 'unknown',
      budgetDecision: 'require_approval',
    })).toBeNull()
  })

  it('parses @hua/policy spend approval reasons and ignores unrelated reasons', () => {
    expect(parseSpendApprovalReason(
      'generate_image，目标 节点-分镜1，模型 GPT Image 1，估算 0.25 USD，额度来源：byok。',
    )).toEqual({
      action: 'generate_image',
      target: '节点-分镜1',
      model: 'GPT Image 1',
      estimate: { amount: 0.25, currency: 'USD' },
      quotaSource: 'byok',
    })

    expect(parseSpendApprovalReason(
      'flow_run_group，目标 分组-序幕，估算 1.5 CNY，额度来源：cloud。',
    )).toEqual({
      action: 'flow_run_group',
      target: '分组-序幕',
      estimate: { amount: 1.5, currency: 'CNY' },
      quotaSource: 'cloud',
    })

    expect(parseSpendApprovalReason('Run shell command rm -rf')).toBeNull()
  })

  it('formats estimates and derives pending, approved, rejected, budget-exceeded, and timed-out statuses', () => {
    expect(formatApprovalEstimate({ amount: 0.25, currency: 'USD' })).toBe('USD 0.25')
    expect(formatApprovalEstimate({ amount: 1.5, currency: 'CNY' })).toBe('CNY 1.50')
    expect(formatApprovalEstimate({ amount: 0.0025, currency: 'USD' })).toBe('USD 0.0025')

    const base = {
      callId: 'c1',
      action: 'generate_image',
      estimate: { amount: 0.25, currency: 'USD' },
      quotaSource: 'byok' as const,
      budgetDecision: 'require_approval' as const,
    }
    expect(deriveApprovalStatus({ ...base, stage: 'request' }, false)).toBe('pending')
    expect(deriveApprovalStatus({ ...base, stage: 'request' }, true)).toBe('unavailable')
    expect(deriveApprovalStatus({ ...base, stage: 'result', userConclusion: 'allowed-once' }, true)).toBe('approved-once')
    expect(deriveApprovalStatus({ ...base, stage: 'result', userConclusion: 'allowed-session' }, true)).toBe('approved-session')
    expect(deriveApprovalStatus({ ...base, stage: 'result', userConclusion: 'rejected' }, true)).toBe('rejected')
    expect(deriveApprovalStatus({ ...base, stage: 'result', userConclusion: 'timed-out' }, true)).toBe('timed-out')
    expect(deriveApprovalStatus({ ...base, stage: 'result', userConclusion: 'unavailable' }, true)).toBe('unavailable')
    expect(deriveApprovalStatus({ ...base, stage: 'result', userConclusion: 'cancelled' }, true)).toBe('cancelled')
    expect(deriveApprovalStatus({ ...base, stage: 'result', budgetDecision: 'allow' }, true)).toBe('auto-allowed')
    expect(deriveApprovalStatus({ ...base, stage: 'result', budgetDecision: 'deny_budget' }, true)).toBe('budget-exceeded')
  })

  it('matches only Hua spend PendingApproval interactions', () => {
    const spendPending: PendingApprovalLike = {
      kind: 'approval',
      key: 'approval:1',
      sessionId: 'sess-1',
      toolName: 'generate_image',
      callId: 'call-1',
      reason: 'generate_image，目标 Shot 1，模型 GPT Image 1，估算 0.25 USD，额度来源：byok。',
      answerable: true,
      answer: vi.fn(async () => {}),
    }
    const matched = matchHuaSpendApproval(spendPending as never)
    expect(matched?.approval).toBe(spendPending)
    expect(matched?.parsedReason?.model).toBe('GPT Image 1')

    const shellPending: PendingApprovalLike = {
      kind: 'approval',
      key: 'approval:2',
      sessionId: 'sess-1',
      toolName: 'bash',
      callId: 'call-2',
      reason: 'Execute shell command',
      answerable: true,
      answer: vi.fn(async () => {}),
    }
    expect(matchHuaSpendApproval(shellPending as never)).toBeNull()

    // Non-spend approval for the same spend tool name and callId must delegate back to default panel.
    const sameToolOtherAsk: PendingApprovalLike = {
      kind: 'approval',
      key: 'approval:3',
      sessionId: 'sess-1',
      toolName: 'generate_image',
      callId: 'call-1',
      reason: 'Allow writing outside workspace?',
      answerable: true,
      answer: vi.fn(async () => {}),
    }
    expect(matchHuaSpendApproval(sameToolOtherAsk as never)).toBeNull()

    // Already-settled durable Hua spend record for the same callId must not be taken over again.
    expect(matchHuaSpendApproval(spendPending as never, () => ({
      callId: 'call-1',
      action: 'generate_image',
      estimate: { amount: 0.25, currency: 'USD' },
      quotaSource: 'byok',
      budgetDecision: 'require_approval',
      userConclusion: 'allowed-once',
      status: 'approved-once',
    }))).toBeNull()

    expect(matchHuaSpendApproval(undefined)).toBeNull()
  })
})

describe('SpendApprovalCard', () => {
  it.each(['en', 'zh'] as const)('renders %s pending card with action, target, model, estimate, quota source, and 3 actions', (lang) => {
    const t = createLocale(lang)
    const dict = lang === 'en' ? en : zh
    const view = render(
      <SpendApprovalCard
        requestKey="approval:10"
        callId="call-pending"
        action="generate_image"
        target="Shot 1 · Sunrise"
        model="GPT Image 1"
        estimate={{ amount: 0.25, currency: 'USD' }}
        quotaSource="byok"
        canAnswer={() => true}
        onAllowOnce={vi.fn(async () => {})}
        onAllowSession={vi.fn(async () => {})}
        onReject={vi.fn(async () => {})}
        t={t}
      />,
    )
    expect(view.getByText(dict.approvalTitle)).toBeTruthy()
    expect(view.getByText(dict.approvalStatusPending)).toBeTruthy()
    expect(view.getByText(dict.approvalActionGenerateImage)).toBeTruthy()
    expect(view.getByText('Shot 1 · Sunrise')).toBeTruthy()
    expect(view.getByText('GPT Image 1')).toBeTruthy()
    expect(view.getByText(dict.approvalEstimateByok.replace('{amount}', 'USD 0.25'))).toBeTruthy()
    expect(view.getByText(dict.sourceByok)).toBeTruthy()
    expect(view.getByRole('button', { name: dict.approvalReject }).hasAttribute('disabled')).toBe(false)
    expect(view.getByRole('button', { name: dict.approvalAllowOnce }).hasAttribute('disabled')).toBe(false)
    expect(view.getByRole('button', { name: dict.approvalAllowSession }).hasAttribute('disabled')).toBe(false)
  })

  it('submits allow-once once and transitions to approved-once', async () => {
    const t = createLocale('zh')
    const onAllowOnce = vi.fn(async () => {})
    const onAllowSession = vi.fn(async () => {})
    const onReject = vi.fn(async () => {})
    const view = render(
      <SpendApprovalCard
        requestKey="approval:11"
        callId="call-once"
        action="generate_video"
        target="分镜组 A"
        model="Seedance 1.0"
        estimate={{ amount: 1.2, currency: 'USD' }}
        quotaSource="cloud"
        canAnswer={() => true}
        onAllowOnce={onAllowOnce}
        onAllowSession={onAllowSession}
        onReject={onReject}
        t={t}
      />,
    )
    expect(view.getByText('USD 1.20（云端额度）')).toBeTruthy()
    expect(view.getByText(zh.sourceCloud)).toBeTruthy()

    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: zh.approvalAllowOnce }))
    })
    expect(onAllowOnce).toHaveBeenCalledTimes(1)
    expect(onAllowSession).not.toHaveBeenCalled()
    expect(onReject).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-approval-status="approved-once"]')).toBeTruthy()
    expect(view.getByRole('button', { name: zh.approvalAllowOnce }).hasAttribute('disabled')).toBe(true)
  })

  it('submits allow-session and recovers cleanly when session grant fails', async () => {
    const t = createLocale('zh')
    const onAllowSession = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(undefined)
    const view = render(
      <SpendApprovalCard
        requestKey="approval:12"
        callId="call-session"
        action="generate_image"
        target="节点 3"
        model="GPT Image 1"
        estimate={{ amount: 0.25, currency: 'USD' }}
        quotaSource="byok"
        canAnswer={() => true}
        onAllowOnce={vi.fn(async () => {})}
        onAllowSession={onAllowSession}
        onReject={vi.fn(async () => {})}
        t={t}
      />,
    )
    const sessionButton = view.getByRole('button', { name: zh.approvalAllowSession })
    await act(async () => { fireEvent.click(sessionButton) })
    expect(view.getByRole('alert').textContent).toBe(zh.approvalSessionGrantFailed)
    expect(sessionButton.hasAttribute('disabled')).toBe(false)

    await act(async () => { fireEvent.click(sessionButton) })
    expect(onAllowSession).toHaveBeenCalledTimes(2)
    expect(view.container.querySelector('[data-approval-status="approved-session"]')).toBeTruthy()
  })

  it('submits reject on click and Escape key', async () => {
    const t = createLocale('en')
    const onReject = vi.fn(async () => {})
    const view = render(
      <SpendApprovalCard
        requestKey="approval:13"
        callId="call-reject"
        action="flow_run_group"
        target="Group · Act 1"
        model="GPT Image 1"
        estimate={{ amount: 0.5, currency: 'USD' }}
        quotaSource="byok"
        canAnswer={() => true}
        onAllowOnce={vi.fn(async () => {})}
        onAllowSession={vi.fn(async () => {})}
        onReject={onReject}
        t={t}
      />,
    )
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: en.approvalReject }))
    })
    expect(onReject).toHaveBeenCalledTimes(1)
    expect(view.container.querySelector('[data-approval-status="rejected"]')).toBeTruthy()
  })

  it('renders explicit timed-out state and marks expired answerable state as unavailable', async () => {
    const t = createLocale('zh')
    const timedOutView = render(
      <SpendApprovalCard
        requestKey="approval:14-timeout"
        callId="call-timeout"
        action="generate_image"
        target="节点 4"
        model="Seedream 3.0"
        estimate={{ amount: 0.12, currency: 'USD' }}
        quotaSource="cloud"
        status="timed-out"
        canAnswer={() => false}
        onAllowOnce={vi.fn(async () => {})}
        onAllowSession={vi.fn(async () => {})}
        onReject={vi.fn(async () => {})}
        t={t}
      />,
    )
    expect(timedOutView.container.querySelector('[data-approval-status="timed-out"]')).toBeTruthy()
    expect(timedOutView.getByText(zh.approvalStatusTimedOut)).toBeTruthy()
    expect(timedOutView.getByText(zh.approvalNoteTimedOut)).toBeTruthy()
    for (const button of timedOutView.getAllByRole('button')) {
      expect(button.hasAttribute('disabled')).toBe(true)
    }
    timedOutView.unmount()

    const onAllowOnce = vi.fn(async () => {})
    const answerable = false
    const view = render(
      <SpendApprovalCard
        requestKey="approval:14"
        callId="call-unavailable"
        action="generate_image"
        target="节点 4"
        model="Seedream 3.0"
        estimate={{ amount: 0.12, currency: 'USD' }}
        quotaSource="cloud"
        canAnswer={() => answerable}
        onAllowOnce={onAllowOnce}
        onAllowSession={vi.fn(async () => {})}
        onReject={vi.fn(async () => {})}
        t={t}
      />,
    )
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: zh.approvalAllowOnce }))
    })
    expect(onAllowOnce).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-approval-status="unavailable"]')).toBeTruthy()
    expect(view.getByText(zh.approvalStatusUnavailable)).toBeTruthy()
    expect(view.getByText(zh.approvalNoteUnavailable)).toBeTruthy()
    for (const button of view.getAllByRole('button')) {
      expect(button.hasAttribute('disabled')).toBe(true)
    }
  })
})

describe('SpendApprovalHistoryView', () => {
  it.each([
    ['pending', en.approvalStatusPending, en.approvalNotePending],
    ['approved-once', en.approvalStatusApprovedOnce, en.approvalNoteApprovedOnce],
    ['approved-session', en.approvalStatusApprovedSession, en.approvalNoteApprovedSession],
    ['auto-allowed', en.approvalStatusAutoAllowed, en.approvalNoteAutoAllowed],
    ['rejected', en.approvalStatusRejected, en.approvalNoteRejected],
    ['budget-exceeded', en.approvalStatusBudgetExceeded, en.approvalNoteBudgetExceeded],
    ['timed-out', en.approvalStatusTimedOut, en.approvalNoteTimedOut],
    ['unavailable', en.approvalStatusUnavailable, en.approvalNoteUnavailable],
    ['cancelled', en.approvalStatusCancelled, en.approvalNoteCancelled],
  ] as const)('renders read-only %s conclusion state with no interactive buttons', (status, statusLabel, note) => {
    const t = createLocale('en')
    const data: HuaApprovalChatData = {
      callId: `history-${status}`,
      action: 'generate_image',
      target: 'Shot 2 · Corridor',
      model: 'GPT Image 1',
      estimate: { amount: 0.25, currency: 'USD' },
      quotaSource: status === 'timed-out' ? 'cloud' : 'byok',
      budgetDecision: status === 'budget-exceeded' ? 'deny_budget' : status === 'auto-allowed' ? 'allow' : 'require_approval',
      status,
    }
    const view = render(<SpendApprovalHistoryView data={data} t={t} />)
    expect(view.getByText(statusLabel)).toBeTruthy()
    expect(view.getByText(note)).toBeTruthy()
    expect(view.queryAllByRole('button')).toHaveLength(0)
  })
})

function createTestPendingApproval(
  key: string,
  sessionId: string,
  callId: string,
  toolName: string,
  reason: string,
  signal: AbortSignal,
): PendingApprovalLike & { delegate(): void; isDelegation(reason: unknown): boolean; abort(reason: unknown): void } {
  const delegated = Symbol('delegated')
  let settled = false
  const completion = Promise.withResolvers<'allowed-once' | 'rejected'>()
  const onAbort = () => {
    if (settled) return
    settled = true
    completion.reject(signal.reason ?? new Error('aborted'))
  }
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()
  return {
    kind: 'approval',
    key,
    sessionId,
    callId,
    toolName,
    reason,
    result: completion.promise,
    get answerable() {
      return !settled
    },
    async answer(outcome) {
      if (settled) throw new Error('already settled')
      settled = true
      signal.removeEventListener('abort', onAbort)
      completion.resolve(outcome)
    },
    delegate() {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      completion.reject(delegated)
    },
    isDelegation(err) {
      return err === delegated
    },
    abort(err) {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      completion.reject(err)
    },
  }
}

describe('SpendApprovalComposer timing regressions', () => {
  const spendReason = 'generate_image，目标 Shot 1，模型 GPT Image 1，估算 0.25 USD，额度来源：byok。'
  const emptyUseChat = ((selector: (snapshot: { nodes: Map<string, unknown> }) => unknown) => (
    selector({ nodes: new Map() })
  )) as never
  const composerProps = (
    pending: PendingApprovalLike,
    matched: NonNullable<ReturnType<typeof matchHuaSpendApproval>>,
    t: ReturnType<typeof createLocale>,
    actions: SpendApprovalActions,
  ): Parameters<typeof SpendApprovalComposer>[0] => ({
    ...({} as Parameters<typeof SpendApprovalComposer>[0]),
    sessionId: SessionId(pending.sessionId),
    pendingInteraction: pending as never,
    matched,
    useChat: emptyUseChat,
    t,
    actions,
  })

  it('invalidates responder A in-flight session grant after delegation so responder B remains authoritative', async () => {
    const t = createLocale('zh')
    const requestController = new AbortController()
    let leaseCounter = 0
    let activeLease: string | null = null
    let hostStatus: CardSpendApprovalStatus = 'pending'
    let releaseDelayedGrant: (() => void) | undefined

    const hostClaim = (): string | null => {
      if (hostStatus !== 'pending') return null
      activeLease = `lease-${++leaseCounter}`
      return activeLease
    }
    const hostRelease = (token: string): boolean => {
      if (activeLease !== token) return false
      activeLease = null
      return true
    }
    const hostGrant = (token: string): boolean => {
      if (hostStatus !== 'pending' || activeLease !== token) return false
      activeLease = null
      hostStatus = 'allowed-session'
      requestController.abort(new Error('Spend approval request settled'))
      return true
    }

    const actionsA: SpendApprovalActions = {
      claimSessionApproval: async () => hostClaim(),
      releaseSessionApproval: async ({ responderToken }) => hostRelease(responderToken),
      grantSessionApproval: async ({ responderToken }) => {
        await new Promise<void>((resolve) => { releaseDelayedGrant = resolve })
        return hostGrant(responderToken)
      },
      getSpendApprovalStatus: async () => hostStatus,
    }
    const actionsB: SpendApprovalActions = {
      claimSessionApproval: async () => hostClaim(),
      releaseSessionApproval: async ({ responderToken }) => hostRelease(responderToken),
      grantSessionApproval: async ({ responderToken }) => hostGrant(responderToken),
      getSpendApprovalStatus: async () => hostStatus,
    }

    const pendingA = createTestPendingApproval('approval:a', 'sess-1', 'call-delegate', 'generate_image', spendReason, requestController.signal)
    const matchedA = matchHuaSpendApproval(pendingA as never)!
    const viewA = render(<SpendApprovalComposer {...composerProps(pendingA, matchedA, t, actionsA)} />)
    // Wait for A's mount claim to settle.
    await act(async () => { await Promise.resolve() })
    expect(activeLease).toBe('lease-1')

    // Click "Allow in this session" on A; RPC is held in flight.
    await act(async () => {
      fireEvent.click(viewA.getByRole('button', { name: zh.approvalAllowSession }))
    })
    expect(releaseDelayedGrant).toBeTypeOf('function')

    // Unmount A and delegate to B before A's RPC reaches Host.
    viewA.unmount()
    pendingA.delegate()
    await expect(pendingA.result).rejects.toBeDefined()

    const pendingB = createTestPendingApproval('approval:b', 'sess-1', 'call-delegate', 'generate_image', spendReason, requestController.signal)
    const matchedB = matchHuaSpendApproval(pendingB as never)!
    const viewB = render(<SpendApprovalComposer {...composerProps(pendingB, matchedB, t, actionsB)} />)
    await act(async () => { await Promise.resolve() })
    expect(activeLease).toBe('lease-2')

    // Deliver A's delayed RPC after B has taken over -> Host MUST reject it and keep B answerable.
    await act(async () => {
      releaseDelayedGrant?.()
      await Promise.resolve()
    })
    expect(hostStatus).toBe('pending')
    expect(pendingB.answerable).toBe(true)

    // B rejects -> local result is rejected and Host never granted session.
    await act(async () => {
      fireEvent.click(viewB.getByRole('button', { name: zh.approvalReject }))
    })
    await expect(pendingB.result).resolves.toBe('rejected')
    expect(hostStatus).toBe('pending')
  })

  it('reconciles lost grant response after Host acceptance and blocks re-selection while unconfirmed', async () => {
    const t = createLocale('zh')
    const requestController = new AbortController()
    let activeLease: string | null = null
    let hostStatus: CardSpendApprovalStatus = 'pending'
    let statusQueryFails = true

    const actions: SpendApprovalActions = {
      claimSessionApproval: async () => {
        activeLease = 'lease-loss-1'
        return activeLease
      },
      releaseSessionApproval: async ({ responderToken }) => {
        if (activeLease === responderToken) activeLease = null
        return true
      },
      grantSessionApproval: async ({ responderToken }) => {
        if (activeLease === responderToken && hostStatus === 'pending') {
          activeLease = null
          hostStatus = 'allowed-session'
        }
        // Simulate network error dropping the response packet after Host already accepted.
        throw new Error('simulated lost response')
      },
      getSpendApprovalStatus: async () => {
        if (statusQueryFails) throw new Error('simulated status query offline')
        return hostStatus
      },
    }

    const pending = createTestPendingApproval('approval:loss', 'sess-1', 'call-loss', 'generate_image', spendReason, requestController.signal)
    const matched = matchHuaSpendApproval(pending as never)!
    const view = render(<SpendApprovalComposer {...composerProps(pending, matched, t, actions)} />)
    await act(async () => { await Promise.resolve() })

    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: zh.approvalAllowSession }))
    })

    // While outcome is unconfirmed: MUST NOT show grant-failed copy and all 3 decision buttons MUST be disabled.
    expect(view.container.querySelector('[data-approval-status="unconfirmed"]')).toBeTruthy()
    expect(view.queryByText(zh.approvalSessionGrantFailed)).toBeNull()
    expect(view.getByRole('alert').textContent).toBe(zh.approvalNoteUnconfirmed)
    expect(view.getByRole('button', { name: zh.approvalReject }).hasAttribute('disabled')).toBe(true)
    expect(view.getByRole('button', { name: zh.approvalAllowOnce }).hasAttribute('disabled')).toBe(true)
    expect(view.getByRole('button', { name: zh.approvalAllowSession }).hasAttribute('disabled')).toBe(true)

    // Once status reconciliation succeeds, card shows confirmed approved-session and keeps decision buttons disabled.
    statusQueryFails = false
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: zh.approvalCheckStatus }))
    })
    expect(view.container.querySelector('[data-approval-status="approved-session"]')).toBeTruthy()
    expect(view.getByRole('button', { name: zh.approvalAllowOnce }).hasAttribute('disabled')).toBe(true)
    expect(view.getByRole('button', { name: zh.approvalReject }).hasAttribute('disabled')).toBe(true)
  })

  async function createRealSpendHost() {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const sessionId = SessionId('sess-real-timing')
    const estimate = { currency: 'USD', amount: 0.25, metrics: { images: 1 } }
    const recorded: Array<{ type: string; data: Record<string, unknown> }> = []
    const session = {
      id: sessionId,
      append: (type: string, data: Record<string, unknown>) => {
        recorded.push({ type, data })
      },
    }
    const agent = { session }

    ctx.provide('remoteAccess', {} as never)
    ctx.provide('typert', {} as never)
    ctx.provide('typertGateway', { registerRemoteService: () => () => {} } as never)
    ctx.provide('genTasks', {} as never)
    ctx.provide('mediaStore', {} as never)
    ctx.provide('huaUsage', { summary: () => ({ groups: [], totals: {} }) } as never)
    ctx.provide('huaTools', {
      get: (name: string) => (name === 'generate_image'
        ? {
          kind: 'job',
          sideEffect: 'spend',
          estimate: async () => estimate,
          approvalDetails: async () => ({ target: 'Shot 1', model: 'GPT Image 1', quotaSource: 'byok' as const }),
        }
        : undefined),
    } as never)
    ctx.provide('approval', {
      request: async (req: { agent: object; callId?: string; toolName: string; reason?: string; signal?: AbortSignal }) => {
        if (req.signal?.aborted) return 'cancelled'
        const answer = ctx.waterfall(
          req.agent as never,
          'approval/request' as never,
          req as never,
          () => Promise.resolve('unavailable'),
        ) as Promise<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>
        if (!req.signal) return await answer
        return await new Promise<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>((resolve) => {
          const onAbort = () => {
            req.signal?.removeEventListener('abort', onAbort)
            resolve('cancelled')
          }
          req.signal?.addEventListener('abort', onAbort, { once: true })
          void answer.then((outcome) => {
            req.signal?.removeEventListener('abort', onAbort)
            resolve(outcome)
          })
        })
      },
    } as never)
    ctx.provide('agents', {
      get: (id: string) => (id === sessionId ? agent : undefined),
    } as never)

    await ctx.plugin(policy)
    const remote = new CardTasksRemote(ctx)
    return { ctx, remote, session, agent, sessionId, estimate, recorded }
  }

  it.each([
    ['rejected', zh.approvalReject, false, 'rejected'],
    ['allowed-once', zh.approvalAllowOnce, true, 'allowed-once'],
  ] as const)(
    'rejects responder A in-flight grant after delegation BEFORE responder B claims (dropped release) and honors B %s',
    async (_label, buttonName, expectedApprove, expectedConclusion) => {
      const t = createLocale('zh')
      const { ctx, remote, session, agent, sessionId, estimate, recorded } = await createRealSpendHost()
      const callId = ToolCallId(`call-delegate-pre-claim-${expectedConclusion}`)

      let pendingA: ReturnType<typeof createTestPendingApproval> | null = null
      let pendingB: ReturnType<typeof createTestPendingApproval> | null = null
      const readyA = Promise.withResolvers<ReturnType<typeof createTestPendingApproval>>()
      const readyB = Promise.withResolvers<ReturnType<typeof createTestPendingApproval>>()

      const disposeA = ctx.on('approval/request' as never, (async (
        req: { toolName: string; callId?: ToolCallId; reason?: string; signal?: AbortSignal },
        next: () => Promise<string>,
      ) => {
        const pending = createTestPendingApproval(
          `approval:a:${callId}`,
          sessionId,
          req.callId ?? callId,
          req.toolName,
          req.reason ?? spendReason,
          req.signal ?? new AbortController().signal,
        )
        pendingA = pending
        readyA.resolve(pending)
        try {
          return await pending.result
        } catch (error) {
          if (pending.isDelegation(error)) return await next()
          throw error
        }
      }) as never)
      const disposeB = ctx.on('approval/request' as never, (async (
        req: { toolName: string; callId?: ToolCallId; reason?: string; signal?: AbortSignal },
      ) => {
        const pending = createTestPendingApproval(
          `approval:b:${callId}`,
          sessionId,
          req.callId ?? callId,
          req.toolName,
          req.reason ?? spendReason,
          req.signal ?? new AbortController().signal,
        )
        pendingB = pending
        readyB.resolve(pending)
        return await pending.result
      }) as never)
      onTestFinished(() => {
        disposeA()
        disposeB()
      })

      const approvePromise = ctx.huaSpendPolicy.approve({
        agent: agent as never,
        name: 'generate_image',
        callId,
        arguments: {},
        signal: new AbortController().signal,
      } as never, estimate)

      const firstPending = await readyA.promise
      const delayedGrantA = Promise.withResolvers<undefined>()
      let delayedGrantAResult: boolean | undefined
      const delayedClaimB = Promise.withResolvers<undefined>()

      const actionsA: SpendApprovalActions = {
        claimSessionApproval: async target => remote.claimSessionApproval(target),
        // Simulate dropped releaseSessionApproval RPC on unmount/delegation.
        releaseSessionApproval: async () => { throw new Error('simulated dropped release') },
        grantSessionApproval: async (target) => {
          await delayedGrantA.promise
          delayedGrantAResult = remote.grantSessionApproval(target)
          return delayedGrantAResult
        },
        getSpendApprovalStatus: async target => remote.getSpendApprovalStatus(target),
      }
      const actionsB: SpendApprovalActions = {
        claimSessionApproval: async (target) => {
          await delayedClaimB.promise
          return remote.claimSessionApproval(target)
        },
        releaseSessionApproval: async target => remote.releaseSessionApproval(target),
        grantSessionApproval: async target => remote.grantSessionApproval(target),
        getSpendApprovalStatus: async target => remote.getSpendApprovalStatus(target),
      }

      const matchedA = matchHuaSpendApproval(firstPending as never)!
      const viewA = render(<SpendApprovalComposer {...composerProps(firstPending as never, matchedA, t, actionsA)} />)
      await act(async () => { await Promise.resolve() })

      // 1. A clicks "Allow in this session" while grant RPC is held in flight.
      await act(async () => {
        fireEvent.click(viewA.getByRole('button', { name: zh.approvalAllowSession }))
      })

      // 2. Unmount A (release is dropped) and delegate to B.
      viewA.unmount()
      pendingA!.delegate()
      const secondPending = await readyB.promise
      const matchedB = matchHuaSpendApproval(secondPending as never)!
      const viewB = render(<SpendApprovalComposer {...composerProps(secondPending as never, matchedB, t, actionsB)} />)
      expect(pendingB!.answerable).toBe(true)

      // 3. Deliver A's delayed grant BEFORE B's claimSessionApproval reaches Host.
      await act(async () => {
        delayedGrantA.resolve(undefined)
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(delayedGrantAResult).toBe(false)
      expect(pendingB!.answerable).toBe(true)
      expect(remote.getSpendApprovalStatus({ sessionId, callId, toolName: 'generate_image' })).toBe('pending')

      // 4. B makes its own decision (reject or allow-once) -> honored and no session grant is left behind.
      await act(async () => {
        fireEvent.click(viewB.getByRole('button', { name: buttonName }))
      })
      await expect(approvePromise).resolves.toBe(expectedApprove)
      delayedClaimB.resolve(undefined)
      viewB.unmount()

      const results = recorded.filter(e => e.type === 'hua/approval' && e.data.callId === callId && e.data.stage === 'result')
      expect(results).toHaveLength(1)
      expect(results[0]?.data.userConclusion).toBe(expectedConclusion)
      expect(ctx.huaPolicy.evaluate(session as never, 'generate_image', estimate)).toEqual({ kind: 'require_approval' })
    },
  )

  it.each([
    ['rejected', zh.approvalReject, false, 'rejected'],
    ['allowed-once', zh.approvalAllowOnce, true, 'allowed-once'],
  ] as const)(
    'invalidates timed-out in-flight grant during status check before allowing re-selection (%s)',
    async (_label, buttonName, expectedApprove, expectedConclusion) => {
      const t = createLocale('zh')
      const { ctx, remote, session, agent, sessionId, estimate, recorded } = await createRealSpendHost()
      const callId = ToolCallId(`call-timeout-reselect-${expectedConclusion}`)

      const ready = Promise.withResolvers<ReturnType<typeof createTestPendingApproval>>()
      const dispose = ctx.on('approval/request' as never, (async (
        req: { toolName: string; callId?: ToolCallId; reason?: string; signal?: AbortSignal },
      ) => {
        const pending = createTestPendingApproval(
          `approval:timeout:${callId}`,
          sessionId,
          req.callId ?? callId,
          req.toolName,
          req.reason ?? spendReason,
          req.signal ?? new AbortController().signal,
        )
        ready.resolve(pending)
        return await pending.result
      }) as never)
      onTestFinished(() => { dispose() })

      const approvePromise = ctx.huaSpendPolicy.approve({
        agent: agent as never,
        name: 'generate_image',
        callId,
        arguments: {},
        signal: new AbortController().signal,
      } as never, estimate)

      const pending = await ready.promise
      const delayedOriginalGrant = Promise.withResolvers<undefined>()
      let delayedOriginalResult: boolean | undefined

      const actions: SpendApprovalActions = {
        claimSessionApproval: async target => remote.claimSessionApproval(target),
        releaseSessionApproval: async target => remote.releaseSessionApproval(target),
        grantSessionApproval: async (target) => {
          // Simulate client timeout while the RPC stays in flight and reaches Host later.
          void delayedOriginalGrant.promise.then(() => {
            delayedOriginalResult = remote.grantSessionApproval(target)
          })
          throw new Error('simulated client RPC timeout')
        },
        getSpendApprovalStatus: async target => remote.getSpendApprovalStatus(target),
      }

      const matched = matchHuaSpendApproval(pending as never)!
      const view = render(<SpendApprovalComposer {...composerProps(pending as never, matched, t, actions)} />)
      await act(async () => { await Promise.resolve() })

      // 1. Click "Allow in this session" -> client times out, status check reaches Host first and returns pending.
      await act(async () => {
        fireEvent.click(view.getByRole('button', { name: zh.approvalAllowSession }))
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(view.getByRole('alert').textContent).toBe(zh.approvalSessionGrantFailed)
      expect(view.getByRole('button', { name: buttonName }).hasAttribute('disabled')).toBe(false)

      // 2. Deliver the delayed original grant RPC -> Host MUST reject it and keep the current approval answerable.
      await act(async () => {
        delayedOriginalGrant.resolve(undefined)
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(delayedOriginalResult).toBe(false)
      expect(pending.answerable).toBe(true)
      expect(remote.getSpendApprovalStatus({ sessionId, callId, toolName: 'generate_image' })).toBe('pending')

      // 3. Re-select reject or allow-once -> honored and next call still requires approval.
      await act(async () => {
        fireEvent.click(view.getByRole('button', { name: buttonName }))
      })
      await expect(approvePromise).resolves.toBe(expectedApprove)
      view.unmount()

      const results = recorded.filter(e => e.type === 'hua/approval' && e.data.callId === callId && e.data.stage === 'result')
      expect(results).toHaveLength(1)
      expect(results[0]?.data.userConclusion).toBe(expectedConclusion)
      expect(ctx.huaPolicy.evaluate(session as never, 'generate_image', estimate)).toEqual({ kind: 'require_approval' })
    },
  )
})
