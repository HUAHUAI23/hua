import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  createUserMessage,
  type MessageSourceMap,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionSeq, type Session, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { CanvasError, type CanvasChange, type CanvasMeta, type CanvasSnapshot } from '@hua/canvas'
import type { CanvasNode } from '@hua/contracts'
import { newCanvasId, newNodeId, type CanvasId } from '@hua/ids'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { apply, type FactsCanvas } from '../src/index.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'legacy-hua-facts': { kind: 'legacy-hua-facts' }
  }
}

const SESSION_ID = brandString<SessionId>('facts-test-session')

interface FakeCanvasState {
  readonly id: CanvasId
  readonly sessionId: SessionId
  title: string
  seq: number
  fingerprint: string
  nodes: readonly CanvasNode[]
  changes: readonly CanvasChange[]
  failure: Error | undefined
  changeFailure: Error | undefined
  lastSinceSeq: number | undefined
}

class FakeCanvas implements FactsCanvas {
  readonly state: FakeCanvasState = {
    id: newCanvasId(),
    sessionId: SESSION_ID,
    title: 'Storyboard',
    seq: 1,
    fingerprint: 'fp-1',
    nodes: [],
    changes: [],
    failure: undefined,
    changeFailure: undefined,
    lastSinceSeq: undefined,
  }

  canvasForSession(sessionId: SessionId): CanvasId | undefined {
    return sessionId === this.state.sessionId ? this.state.id : undefined
  }

  read(id: CanvasId): CanvasSnapshot {
    this.assert(id)
    this.failIfNeeded()
    return { id, seq: this.state.seq, nodes: this.state.nodes, edges: [] }
  }

  get(id: CanvasId): CanvasMeta {
    this.assert(id)
    this.failIfNeeded()
    return {
      id,
      title: this.state.title,
      sessionId: this.state.sessionId,
      createdAt: 1,
      updatedAt: 1,
    }
  }

  fingerprint(id: CanvasId): string {
    this.assert(id)
    this.failIfNeeded()
    return this.state.fingerprint
  }

  describeChanges(id: CanvasId, sinceSeq: number): readonly CanvasChange[] {
    this.assert(id)
    this.state.lastSinceSeq = sinceSeq
    this.failIfNeeded(this.state.changeFailure)
    return this.state.changes.filter(change => change.seq > sinceSeq)
  }

  private assert(id: CanvasId): void {
    if (id !== this.state.id) throw new CanvasError('Canvas not found.', 'HUA_CANVAS_NOT_FOUND')
  }

  private failIfNeeded(error = this.state.failure): void {
    if (error !== undefined) throw error
  }
}

function text(message: UserMessage): string {
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

function messagesOf(decision: PreStepDecision): readonly UserMessage[] {
  return decision.kind === 'enter' ? decision.messages : []
}

function factsMessage(messages: readonly UserMessage[]): UserMessage | undefined {
  return messages.find(message => message.source.kind === 'hua-facts')
}

function eventsOf(session: Session, type: SessionEvent['type']): readonly SessionEvent[] {
  return session.snapshotEvents().filter(event => event.type === type)
}

async function setup(seed?: (canvas: FakeCanvas) => readonly SessionEvent[]): Promise<{
  ctx: Context
  agent: Agent
  canvas: FakeCanvas
}> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const canvas = new FakeCanvas()
  ctx.provide('canvas', canvas as never)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(TokenMeter)
  apply(ctx, { overviewTokenLimit: 300, changesTokenLimit: 200 })
  await mountAgentLoopTestHarness(ctx)
  const events = seed?.(canvas)
  const handle = events === undefined
    ? await ctx.agents.create({ sessionId: SESSION_ID })
    : await ctx.agents.createFromData(
      await ctx.sessionData.create(SESSION_ID, {}, { seed: events }),
      { mode: 'restore' },
    )
  return { ctx, agent: handle.agent, canvas }
}

async function step(
  ctx: Context,
  agent: Agent,
  messages: readonly UserMessage[],
  terminal: () => Promise<PreStepDecision> = () => Promise.resolve({ kind: 'enter', messages: [...messages] }),
): Promise<PreStepDecision> {
  const decision = await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    {
      modelSelection: { provider: 'mock', model: 'mock' },
      messages: [...messages],
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    },
    terminal,
  )
  if (decision.kind === 'enter') {
    for (const message of decision.messages) {
      if (messages.includes(message)) continue
      agent.session.append('user/message', message, { surfaceOp: 'append' })
    }
  }
  await new Promise<void>(resolve => { queueMicrotask(resolve) })
  return decision
}

function user(textValue: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text: textValue }], source: { kind: 'user' } })
}

function userEvent(textValue: string, seq: number): SessionEvent<'user/message'> {
  return {
    type: 'user/message', seq: SessionSeq(seq), time: seq + 1,
    data: user(textValue), surfaceOp: 'append',
  }
}

function factsEvent(canvasId: CanvasId, seq: number, canvasSeq: number, fingerprint: string): SessionEvent<'user/message'> {
  const content = `Recorded overview at ${canvasSeq}`
  const message = createUserMessage({
    content: [{ type: 'text', text: content }],
    source: {
      kind: 'hua-facts', form: 'snapshot', sections: [{ name: 'hua-facts', text: content }],
      canvasId, seq: canvasSeq, fingerprint, factKind: 'overview', includedCount: 1, collapsedCount: 0,
      contentHash: 'recorded',
    },
  })
  return { type: 'user/message', seq: SessionSeq(seq), time: seq + 1, data: message, surfaceOp: 'append' }
}

function watermarkEvent(canvasId: CanvasId, seq: number, canvasSeq: number, fingerprint: string): SessionEvent<'hua/facts-watermark'> {
  return {
    type: 'hua/facts-watermark', seq: SessionSeq(seq), time: seq + 1,
    data: { sessionId: SESSION_ID, canvasId, seq: canvasSeq, fingerprint }, ignorable: true,
  }
}

function runtime(): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text: 'runtime context' }],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'runtime', text: 'runtime context' }] },
  })
}

function textNode(textValue: string, id = newNodeId()): CanvasNode {
  return {
    id,
    createdBy: 'person',
    data: { nodeType: 'text', title: 'Note', text: textValue },
    frame: { position: { x: 0, y: 0 }, size: { width: 120, height: 80 } },
  }
}

describe('@hua/facts', () => {
  it('replays a recorded message body when its source kind is unknown to the current reader', async () => {
    const { agent } = await setup()
    const legacy = createUserMessage({
      content: [{ type: 'text', text: 'recorded facts from an older producer' }],
      source: { kind: 'legacy-hua-facts' },
    })
    agent.session.append('user/message', legacy, { surfaceOp: 'append' })

    expect(agent.session.deriveMessages()).toContainEqual(legacy)
  })

  it('injects an overview after user input and before runtime context, then records its source', async () => {
    const { ctx, agent } = await setup()
    const decision = await step(ctx, agent, [user('remember this'), runtime()])
    const messages = messagesOf(decision)
    expect(messages.map(message => message.source.kind)).toEqual(['user', 'hua-facts', 'runtime-context'])
    expect(text(factsMessage(messages)!)).toContain('Current canvas "Storyboard" has 0 nodes.')
    expect(text(factsMessage(messages)!)).toContain('Use canvas_read to inspect node details.')
    const injected = eventsOf(agent.session, 'hua/facts-injected')
    expect(injected).toHaveLength(1)
    expect(injected[0]).toMatchObject({ ignorable: true, data: { seq: 1, factKind: 'overview', includedCount: 1, collapsedCount: 0 } })
  })

  it('injects only external changes and advances a watermark for Agent and plan changes', async () => {
    const { ctx, agent, canvas } = await setup()
    await step(ctx, agent, [user('first')])
    const node = textNode('user edit')
    canvas.state.nodes = [node]
    canvas.state.seq = 4
    canvas.state.fingerprint = 'fp-4'
    canvas.state.changes = [
      { seq: 2, origin: { author: 'agent', sessionId: 's', callId: 'c' }, kind: 'node_added', nodeId: node.id, summary: 'agent node' },
      { seq: 3, origin: { author: 'plan', planRunId: 'p' }, kind: 'field_changed', nodeId: node.id, field: 'text', summary: 'plan text' },
      { seq: 4, origin: { author: 'person', clientId: 'person-1' }, kind: 'field_changed', nodeId: node.id, field: 'text', summary: 'user edit' },
    ]
    const second = await step(ctx, agent, [user('second')])
    expect(text(factsMessage(messagesOf(second))!)).toContain('user edit')
    expect(text(factsMessage(messagesOf(second))!)).not.toContain('agent node')
    expect(text(factsMessage(messagesOf(second))!)).not.toContain('plan text')

    canvas.state.seq = 5
    canvas.state.fingerprint = 'fp-5'
    canvas.state.changes = [{ seq: 5, origin: { author: 'agent', sessionId: 's', callId: 'c2' }, kind: 'field_changed', nodeId: node.id, field: 'text', summary: 'agent only' }]
    const third = await step(ctx, agent, [user('third')])
    expect(messagesOf(third).map(message => text(message))).toEqual(['third'])
    expect(eventsOf(agent.session, 'hua/facts-watermark')).toHaveLength(1)
    expect(eventsOf(agent.session, 'hua/facts-watermark')[0]).toMatchObject({ ignorable: true, data: { seq: 5, fingerprint: 'fp-5' } })
    expect((await agent.session.readEvents()).find(event => event.type === 'hua/facts-watermark'))
      .toMatchObject({ ignorable: true, data: { seq: 5, fingerprint: 'fp-5' } })
  })

  it('restores the latest cursor across interleaved messages and events without audit copies', async () => {
    const { ctx, agent, canvas } = await setup(current => [
      userEvent('before facts', 0),
      factsEvent(current.state.id, 1, 2, 'fp-2'),
      watermarkEvent(current.state.id, 2, 4, 'fp-4'),
      userEvent('after watermark', 3),
      factsEvent(current.state.id, 4, 7, 'fp-7'),
    ])
    canvas.state.seq = 8
    canvas.state.fingerprint = 'fp-8'
    canvas.state.changes = [{
      seq: 8, origin: { author: 'person', clientId: 'person-1' }, kind: 'field_changed', summary: 'new edit',
    }]

    expect((await agent.session.readEvents()).some(event => event.type === 'hua/facts-injected')).toBe(false)
    const decision = await step(ctx, agent, [user('continue')])

    expect(canvas.state.lastSinceSeq).toBe(7)
    expect(text(factsMessage(messagesOf(decision))!)).toContain('new edit')
  })

  it('re-injects an overview after an older reader skips the only watermark', async () => {
    const { ctx, agent } = await setup(current => {
      const events: readonly SessionEvent[] = [
        userEvent('recorded user message', 0),
        watermarkEvent(current.state.id, 1, 5, 'fp-5'),
      ]
      return events.filter(event => event.type !== 'hua/facts-watermark')
    })

    const decision = await step(ctx, agent, [user('continue after restore')])

    expect(text(factsMessage(messagesOf(decision))!)).toContain('Canvas overview:')
    expect(agent.session.deriveMessages().some(message =>
      message.role === 'user' && text(message) === 'recorded user message'))
      .toBe(true)
  })

  it('calls next before reading facts and does not inject after a downstream rejection', async () => {
    const { ctx, agent } = await setup()
    const next = vi.fn(async () => ({ kind: 'reject' as const, reason: { kind: 'cancelled' as const } }))
    const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
      modelSelection: { provider: 'mock', model: 'mock' },
      messages: [user('rejected')],
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    }, next)
    expect(next).toHaveBeenCalledOnce()
    expect(decision.kind).toBe('reject')
    expect(eventsOf(agent.session, 'hua/facts-injected')).toHaveLength(0)
  })

  it('records a corrective read-error message without advancing the cursor', async () => {
    const { ctx, agent, canvas } = await setup()
    canvas.state.failure = new CanvasError('Canvas storage failed.', 'HUA_CANVAS_STORAGE_FAILED')
    const first = await step(ctx, agent, [user('try canvas')])
    const errorMessage = messagesOf(first).find(message => message.source.kind === 'hua-facts-read-error')!
    expect(text(errorMessage)).toContain('Use canvas_read to retry.')
    expect(errorMessage.source).toMatchObject({ errorCode: 'HUA_CANVAS_STORAGE_FAILED' })
    expect(eventsOf(agent.session, 'hua/facts-read-failed')).toHaveLength(1)
    expect(eventsOf(agent.session, 'hua/facts-watermark')).toHaveLength(0)
  })

  it.each(['HUA_CANVAS_CHANGE_CURSOR_EXPIRED', 'HUA_CANVAS_CHANGE_HISTORY_UNAVAILABLE'] as const)(
    'restores the cursor from the durable facts source and re-sends an overview after %s', async errorCode => {
    const { ctx, agent, canvas } = await setup()
    await step(ctx, agent, [user('first')])
    const firstFacts = factsMessage(messagesOf(await step(ctx, agent, [user('empty change')])))
    expect(firstFacts).toBeUndefined()

    canvas.state.seq = 8
    canvas.state.fingerprint = 'fp-8'
    canvas.state.changes = []
    canvas.state.changeFailure = new CanvasError('Change history is unavailable.', errorCode)
    const expired = await step(ctx, agent, [user('recover')])
    expect(text(factsMessage(messagesOf(expired))!)).toContain('Canvas overview:')
    expect(eventsOf(agent.session, 'hua/facts-injected')).toHaveLength(2)
    },
  )

  it('folds complete change entries under the 200 token budget', async () => {
    const { ctx, agent, canvas } = await setup()
    await step(ctx, agent, [user('first')])
    const node = textNode('a')
    canvas.state.seq = 4
    canvas.state.fingerprint = 'fp-4'
    canvas.state.nodes = [node]
    canvas.state.changes = Array.from({ length: 12 }, (_, index) => ({
      seq: index + 2,
      origin: { author: 'person', clientId: 'person-1' } as const,
      kind: 'field_changed' as const,
      nodeId: node.id,
      field: 'text',
      summary: `change-${index}-${'x'.repeat(40)}`,
    }))
    canvas.state.seq = 13
    const delta = await step(ctx, agent, [user('many changes')])
    const fact = factsMessage(messagesOf(delta))!
    expect(fact.source).toMatchObject({ factKind: 'changes' })
    expect(text(fact)).toContain('more change')
    expect(text(fact)).toContain('canvas_read')
    expect((fact.source as MessageSourceMap['hua-facts']).collapsedCount).toBeGreaterThan(0)
  })

  it('filters Agent and plan origins in the service changes contract', async () => {
    const { ctx, agent, canvas } = await setup()
    const service = ctx.huaFacts
    canvas.state.changes = [
      { seq: 2, origin: { author: 'agent', sessionId: 's', callId: 'c' }, kind: 'node_added' },
      { seq: 3, origin: { author: 'plan', planRunId: 'p' }, kind: 'node_removed' },
      { seq: 4, origin: { author: 'person', clientId: 'p' }, kind: 'edge_changed' },
    ]
    const result = await service.changes(agent.session.id, 1)
    expect(result.changes.map(change => change.seq)).toEqual([4])
  })
})
