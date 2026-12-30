// @vitest-environment jsdom
import { newCanvasId, newMediaObjectId, newNodeId } from '@hua/ids'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  deriveApprovalStatus,
  formatApprovalEstimate,
  parseHuaApprovalEventData,
  type HuaApprovalChatData,
} from '../src/client/approval-definition.ts'
import { en, zh } from '../src/client/locales.ts'
import {
  matchHuaSpendApproval,
  SpendApprovalCard,
  SpendApprovalComposer,
  SpendApprovalHistoryView,
  type PendingApprovalLike,
} from '../src/client/spend-approval-card.tsx'

afterEach(cleanup)

function shot(name: string) {
  return { canvasId: newCanvasId(), title: 'Episode', nodes: [{ nodeId: newNodeId(), name, video: false }] }
}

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
      callId: 'call-1b',
      stage: 'request',
      action: 'generate_video',
      target: 'Shot 2 · Rain',
      model: 'Seedance 1.0',
      estimate: { amount: 3, currency: 'CNY' },
      sessionSpent: { amount: 1.5, currency: 'CNY' },
      quotaSource: 'byok',
      budgetDecision: 'require_approval',
    })).toEqual({
      callId: 'call-1b',
      stage: 'request',
      action: 'generate_video',
      target: 'Shot 2 · Rain',
      model: 'Seedance 1.0',
      estimate: { amount: 3, currency: 'CNY' },
      sessionSpent: { amount: 1.5, currency: 'CNY' },
      quotaSource: 'byok',
      budgetDecision: 'require_approval',
    })

    expect(parseHuaApprovalEventData({
      callId: 'call-1c',
      stage: 'request',
      action: 'generate_video',
      estimate: { amount: 3, currency: 'CNY' },
      sessionSpent: { amount: -0.5, currency: 'CNY' },
      quotaSource: 'byok',
      budgetDecision: 'require_approval',
    })).toBeNull()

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

  it('reads the specification and cloud quote expiry from durable records', () => {
    const record = {
      callId: 'call-cloud', stage: 'request', action: 'generate_video', spec: { resolution: '720p' },
      estimate: { amount: 25, currency: 'HUA_CREDIT' }, quote: { priceVersion: '3', expiresAt: 60_000 },
      quotaSource: 'cloud', budgetDecision: 'require_approval',
    }
    const { quote: _quote, ...shown } = record
    expect(parseHuaApprovalEventData(record)).toEqual({ ...shown, quoteExpiresAt: 60_000 })
    for (const malformed of [{ spec: { resolution: 720 } }, { spec: {} }, { quote: { priceVersion: '3' } }]) {
      expect(parseHuaApprovalEventData({ ...record, ...malformed })).toBeNull()
    }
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
  it.each(['zh', 'en'] as const)('locates individual %s batch targets without approving or revealing keys', async (language) => {
    const t = createLocale(language)
    const canvasId = newCanvasId()
    const first = newNodeId()
    const second = newNodeId()
    const thumbnail = { mediaId: newMediaObjectId(), video: true }
    const targets = { canvasId, title: 'Episode', ordinal: 2, nodes: [
      { nodeId: first, name: 'Shot', ordinal: 1, video: false },
      { nodeId: second, name: 'Shot', ordinal: 2, video: true, thumbnail,
        settings: { model: 'Seedance 2.0', resolution: '720p', ratio: '16:9', duration: 6, count: 1 } },
    ] }
    const submit = vi.fn(async () => {})
    const locate = vi.fn(async () => false)
    const view = render(<SpendApprovalCard requestKey="group" action="flow_run"
      canAnswer={() => true} onAllowOnce={submit} onReject={submit} t={t} targets={targets} locate={locate} />)
    expect(view.getByText('Episode (2)')).toBeTruthy()
    expect(view.getByText('Shot (1)')).toBeTruthy()
    expect(view.container.textContent).toContain('Seedance 2.0 · 720p · 16:9 · 6 ' + (language === 'zh' ? '秒' : 's'))
    expect(view.container.textContent).not.toContain(first)
    expect(view.container.textContent).not.toContain('flow_run')
    const image = view.container.querySelector('img')!
    expect(image.src).toContain(`${thumbnail.mediaId}?v=poster`)
    vi.useFakeTimers()
    try {
      fireEvent.error(image)
      expect(view.container.querySelector('img')).toBeNull()
      act(() => { vi.advanceTimersByTime(1000) })
      const retried = view.container.querySelector('img')!
      expect(retried.src).toBe(image.src)
      fireEvent.load(retried)
      expect(view.container.querySelector('[data-video-poster="ready"]')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
    await act(async () => { fireEvent.click(view.getByText('Shot (2)')) })
    expect(locate).toHaveBeenCalledExactlyOnceWith(canvasId, second)
    expect(view.getByText(t('unavailable'))).toBeTruthy()
    expect(submit).not.toHaveBeenCalled()
  })

  it('keeps invalid targets and internal identifiers out of the card', () => {
    const id = newNodeId()
    const event = parseHuaApprovalEventData({
      callId: id, action: 'retry_task', stage: 'request', target: id, targets: { title: ' ', nodes: [] },
      estimate: { amount: 1, currency: 'USD' }, quotaSource: 'byok', budgetDecision: 'require_approval',
    })
    expect(event?.targets).toBeUndefined()
    if (!event) throw new Error('Missing approval')
    const view = render(<SpendApprovalHistoryView data={{ ...event, status: 'pending' }} t={createLocale('zh')} />)
    expect(view.getByText('重试生成')).toBeTruthy()
    expect(view.container.textContent).not.toContain(id)
    expect(view.container.querySelector('[title]')).toBeNull()
  })

  it.each(['en', 'zh'] as const)('shows single-node settings once in %s while retaining other price fields', lang => {
    const t = createLocale(lang)
    const dict = lang === 'en' ? en : zh
    const targets = shot('sh_dock 首帧')
    const settings = { model: 'GPT Image 1', resolution: '1536x1024', ratio: '3:2', count: 1 }
    const view = render(<SpendApprovalCard requestKey="approval:10" callId="call-pending" action="generate_image"
      targets={{ ...targets, nodes: [{ ...targets.nodes[0]!, settings }] }} model={settings.model}
      spec={{ size: settings.resolution, quality: 'high' }} estimate={{ amount: 0.25, currency: 'USD' }}
      sessionSpent={{ amount: 0.4, currency: 'USD' }} quotaSource="byok" canAnswer={() => true}
      onAllowOnce={vi.fn(async () => {})} onAllowSession={vi.fn(async () => {})} onReject={vi.fn(async () => {})} t={t} />)
    expect(view.getAllByText(/GPT Image 1/)).toHaveLength(1)
    expect(view.getAllByText(/1536x1024/)).toHaveLength(1)
    expect(view.getByText(dict.specQuality + ' ' + dict.specHigh)).toBeTruthy()
    expect(view.container.textContent).not.toMatch(/sh_dock|high|generate_image/)
    expect(view.container.textContent).toContain(dict.approvalFirstFrame)
    for (const label of [dict.approvalFieldEstimate, dict.approvalFieldSessionSpent, dict.approvalFieldSource]) {
      expect(view.getByText(label)).toBeTruthy()
    }
  })

  it.each(['en', 'zh'] as const)('renders %s pending card with action, target, model, estimate, quota source, and 3 actions', (lang) => {
    const t = createLocale(lang)
    const dict = lang === 'en' ? en : zh
    const view = render(
      <SpendApprovalCard
        requestKey="approval:10"
        callId="call-pending"
        action="generate_image"
        targets={shot('Shot 1 · Sunrise')}
        model="GPT Image 1"
        estimate={{ amount: 0.25, currency: 'USD' }}
        sessionSpent={{ amount: 0.4, currency: 'USD' }}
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
    expect(view.getByText(dict.approvalFieldSessionSpent)).toBeTruthy()
    expect(view.getByText('USD 0.40')).toBeTruthy()
    expect(view.getByText(dict.sourceByok)).toBeTruthy()
    expect(view.getByRole('button', { name: dict.approvalReject }).hasAttribute('disabled')).toBe(false)
    expect(view.getByRole('button', { name: dict.approvalAllowOnce }).hasAttribute('disabled')).toBe(false)
    expect(view.getByRole('button', { name: dict.approvalAllowSession }).hasAttribute('disabled')).toBe(false)
  })

  it.each(['en', 'zh'] as const)('shows the %s cloud source, model, specification and price together and accepts approval five minutes later', async lang => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const t = createLocale(lang)
    const dict = lang === 'en' ? en : zh
    const onAllowOnce = vi.fn(async () => {})
    const view = render(
      <SpendApprovalCard
        requestKey="approval:cloud"
        targets={shot('Shot 1')}
        action="generate_video"
        model="Seedance 2.0"
        spec={{ resolution: '720p', fps: '24' }}
        estimate={{ amount: 25, currency: 'HUA_CREDIT' }}
        sessionSpent={{ amount: 40, currency: 'HUA_CREDIT' }}
        quotaSource="cloud"
        canAnswer={() => true}
        onAllowOnce={onAllowOnce}
        onReject={vi.fn(async () => {})}
        t={t}
      />,
    )
    const fields = Object.fromEntries([...view.container.querySelectorAll('dt')].map(term => [term.textContent, term.nextSibling?.textContent]))
    expect(fields).toEqual({
      [dict.approvalFieldAction]: dict.approvalActionGenerateVideo,
      Episode: 'Shot 1',
      [dict.approvalFieldModel]: 'Seedance 2.0',
      [dict.approvalFieldSpec]: `${dict.specResolution} 720p · fps 24`,
      [dict.approvalFieldEstimate]: lang === 'en' ? '25 credits' : '25 额度',
      [dict.approvalFieldSessionSpent]: lang === 'en' ? '40 credits' : '40 额度',
      [dict.approvalFieldSource]: dict.sourceCloud,
    })
    const before = view.container.textContent
    act(() => { vi.advanceTimersByTime(300_000) })
    expect(view.container.textContent).toBe(before)
    await act(async () => { fireEvent.click(view.getByRole('button', { name: dict.approvalAllowOnce })) })
    expect(onAllowOnce).toHaveBeenCalledOnce()
  })

  it.each(['en', 'zh'] as const)('shows the %s unknown price without a zero estimate or session amount', lang => {
    const dict = lang === 'en' ? en : zh
    const price = { amount: 0, currency: 'UNPRICED' }
    const view = render(
      <SpendApprovalCard
        requestKey="approval:plugin"
        action="generate_video"
        estimate={price}
        sessionSpent={price}
        quotaSource="byok"
        canAnswer={() => true}
        onAllowOnce={vi.fn(async () => {})}
        onReject={vi.fn(async () => {})}
        t={createLocale(lang)}
      />,
    )
    expect(view.getByText(dict.priceUnknown)).toBeTruthy()
    expect(view.container.textContent).not.toContain('UNPRICED')
    expect(view.queryByText(dict.approvalFieldSessionSpent)).toBeNull()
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
        targets={shot('分镜组 A')}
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
        targets={shot('节点 3')}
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
        targets={shot('Group · Act 1')}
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
        targets={shot('节点 4')}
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
        targets={shot('节点 4')}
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
      sessionSpent: { amount: 0.5, currency: 'USD' },
      quotaSource: status === 'timed-out' ? 'cloud' : 'byok',
      budgetDecision: status === 'budget-exceeded' ? 'deny_budget' : status === 'auto-allowed' ? 'allow' : 'require_approval',
      status,
    }
    const view = render(<SpendApprovalHistoryView data={data} t={t} />)
    expect(view.getByText(statusLabel)).toBeTruthy()
    expect(view.getByText(note)).toBeTruthy()
    expect(view.getByText(en.approvalFieldSessionSpent)).toBeTruthy()
    expect(view.getByText('USD 0.50')).toBeTruthy()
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
  const completion = Promise.withResolvers<'allowed-once' | 'allowed-session' | 'rejected'>()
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

describe('SpendApprovalComposer', () => {
  const spendReason = 'generate_image，目标 Shot 1，模型 GPT Image 1，估算 0.25 USD，额度来源：byok。'
  function record(pending: PendingApprovalLike): HuaApprovalChatData {
    return {
      action: pending.toolName, callId: pending.callId!, targets: shot('Shot 1'),
      estimate: { amount: 0.25, currency: 'USD' }, quotaSource: 'byok', budgetDecision: 'require_approval', status: 'pending',
    }
  }

  function chat(data?: HuaApprovalChatData) {
    const nodes = new Map<string, unknown>()
    if (data) nodes.set(data.callId, { kind: 'hua-approval', data })
    return ((selector: (snapshot: { nodes: Map<string, unknown> }) => unknown) => selector({ nodes })) as never
  }
  const composerProps = (
    pending: PendingApprovalLike,
    matched: NonNullable<ReturnType<typeof matchHuaSpendApproval>>,
    t: ReturnType<typeof createLocale>,
  ): Parameters<typeof SpendApprovalComposer>[0] => ({
    ...({} as Parameters<typeof SpendApprovalComposer>[0]),
    sessionId: SessionId(pending.sessionId),
    pendingInteraction: pending as never,
    matched,
    useChat: chat(record(pending)),
    t,
  })

  it.each(['generate_image', 'generate_video', 'flow_run', 'run_downstream', 'retry_task', 'generate_asset_images'])(
    'waits for the matching target before accepting %s by button or Enter', async action => {
      const id = newNodeId()
      const name = action === 'generate_asset_images' ? '林岚\n雨夜，规格 故事' : id
      const reason = `${action}，目标 ${name}（数量 1），模型 片场，估算 1 USD，本会话已用 0 USD，额度来源：byok。`
      const pending = createTestPendingApproval('approval:wait', 'session', 'call', action, reason, new AbortController().signal)
      const data = record(pending)
      const { targets, ...withoutTargets } = data
      const matched = matchHuaSpendApproval(pending as never)!
      const props = composerProps(pending, matched, createLocale('zh'))
      const view = render(<SpendApprovalComposer {...props} useChat={chat()} />)
      const card = view.container.querySelector('section')!
      const once = view.getByRole('button', { name: zh.approvalAllowOnce })
      const session = view.getByRole('button', { name: zh.approvalAllowSession })
      const reject = view.getByRole('button', { name: zh.approvalReject })
      for (const current of [undefined, { ...data, callId: 'elsewhere' }, { ...data, action: 'other' }, withoutTargets]) {
        view.rerender(<SpendApprovalComposer {...props} useChat={chat(current)} />)
        expect(card.textContent).toContain(zh.approvalTargetsPending)
        expect(card.textContent).not.toContain(action)
        expect(card.textContent).not.toContain(id)
        expect(reject.hasAttribute('disabled')).toBe(false)
        for (const button of [once, session]) {
          expect(button.hasAttribute('disabled')).toBe(true)
          fireEvent.click(button)
        }
        fireEvent.keyDown(card, { key: 'Enter' })
        expect(pending.answerable).toBe(true)
      }
      if (action === 'generate_asset_images') {
        targets!.nodes = [{ name, video: false }]
        expect(matchHuaSpendApproval(pending as never, () => data)?.approval).toBe(pending)
      }
      view.rerender(<SpendApprovalComposer {...props} useChat={chat(data)} />)
      expect(card.textContent).toContain(targets!.nodes[0]!.name)
      expect(card.textContent).not.toContain(id)
      expect(card.textContent).not.toContain('片场')
      expect(once.hasAttribute('disabled')).toBe(false)
      expect(session.hasAttribute('disabled')).toBe(false)
      await act(async () => { fireEvent.keyDown(card, { key: 'Enter' }) })
      await expect(pending.result).resolves.toBe('allowed-once')
    },
  )

  it.each([
    [zh.approvalAllowOnce, 'allowed-once', 'approved-once'],
    [zh.approvalAllowSession, 'allowed-session', 'approved-session'],
    [zh.approvalReject, 'rejected', 'rejected'],
  ] as const)(
    'submits %s directly through PendingApproval.answer(%s)',
    async (buttonName, expectedDecision, expectedStatus) => {
      const t = createLocale('zh')
      const controller = new AbortController()
      const pending = createTestPendingApproval('approval:direct', 'sess-1', 'call-direct', 'generate_image', spendReason, controller.signal)
      const matched = matchHuaSpendApproval(pending as never)!
      const view = render(<SpendApprovalComposer {...composerProps(pending, matched, t)} />)

      await act(async () => {
        fireEvent.click(view.getByRole('button', { name: buttonName }))
      })
      await expect(pending.result).resolves.toBe(expectedDecision)
      expect(view.container.querySelector(`[data-approval-status="${expectedStatus}"]`)).toBeTruthy()
      expect(pending.answerable).toBe(false)
    },
  )

  it('transitions to unavailable when pending approval is aborted before clicking', async () => {
    const t = createLocale('zh')
    const controller = new AbortController()
    const pending = createTestPendingApproval('approval:aborted', 'sess-1', 'call-aborted', 'generate_image', spendReason, controller.signal)
    const matched = matchHuaSpendApproval(pending as never)!
    const view = render(<SpendApprovalComposer {...composerProps(pending, matched, t)} />)

    controller.abort(new Error('cancelled'))
    await expect(pending.result).rejects.toThrow('cancelled')

    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: zh.approvalAllowSession }))
    })
    expect(view.container.querySelector('[data-approval-status="unavailable"]')).toBeTruthy()
  })
})
