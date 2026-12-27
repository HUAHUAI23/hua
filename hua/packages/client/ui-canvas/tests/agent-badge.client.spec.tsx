// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as Y from 'yjs'
import type { CanvasFrame } from '@hua/canvas-yjs/types'
import { newCanvasId, newNodeId } from '@hua/ids'
import type {} from '../src/client/index.ts'
import { AGENT_HIGHLIGHT_DURATION_MS, AgentBadge } from '../src/client/agent-badge.tsx'
import { Surface } from '../src/client/surface.tsx'
import type { Actions } from '../src/client/sync.ts'
import { imageService } from './images.client.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const dict: Record<string, string> = {
  preview: 'Node preview', add: 'Add text', title: 'Text', fit: 'Fit view',
  loading: 'Opening canvas…', empty: 'Add a text node to begin.',
  offline: 'Canvas disconnected.', retry: 'Reconnect', failed: 'Could not save the change.',
  input: 'Text for a new node', zoomIn: 'Zoom in', zoomOut: 'Zoom out',
  agentBadge: 'Agent', agentEditing: 'Assistant editing', planBadge: 'Plan',
  agentCreated: 'Created by Agent', agentModified: 'Modified by Agent',
  planCreated: 'Created by Plan', planModified: 'Modified by Plan',
  sourceConversation: 'Conversation', sourceToolCall: 'Tool call', sourcePlanRun: 'Plan run',
  locateConversation: 'Locate in conversation',
  locatingConversation: 'Locating…',
  locateNotFound: 'Could not find the source message in the conversation.',
  locateSessionFailed: 'Could not open the source conversation.',
  noModelSelected: 'No model selected', videoEmpty: 'No video output yet',
  videoPromptEmpty: 'No prompt yet', videoFailed: 'Video generation failed',
  videoPosterUnavailable: 'Poster preview unavailable',
}
const translate = (key: string): string => dict[key] ?? key

function stubFlowViewport() {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  if (typeof globalThis.DOMMatrixReadOnly === 'undefined') {
    vi.stubGlobal('DOMMatrixReadOnly', class {
      m22 = 1
    })
  }
  Object.defineProperties(HTMLElement.prototype, {
    offsetHeight: { configurable: true, value: 600 },
    offsetWidth: { configurable: true, value: 900 },
  })
}

function addTextNode(doc: Y.Doc, id: string, createdBy: 'person' | 'agent' | 'plan', title: string, text: string, x: number) {
  const node = new Y.Map<unknown>()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', createdBy)
  const data = new Y.Map<unknown>()
  node.set('data', data)
  data.set('nodeType', 'text')
  data.set('title', title)
  data.set('text', new Y.Text(text))
  const frame = new Y.Map<unknown>()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x, y: 0 })
}

function addVideoNode(
  doc: Y.Doc,
  id: string,
  createdBy: 'person' | 'agent' | 'plan',
  title: string,
  prompt: string,
  x: number,
) {
  const node = new Y.Map<unknown>()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', createdBy)
  const data = new Y.Map<unknown>()
  node.set('data', data)
  data.set('nodeType', 'video_generation')
  data.set('title', title)
  data.set('prompt', new Y.Text(prompt))
  data.set('params', { duration: 5 })
  data.set('mediaSlots', {})
  data.set('mediaView', { versions: [] })
  const frame = new Y.Map<unknown>()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x, y: 0 })
  return data
}

function createFrameQueue() {
  const queue: CanvasFrame[] = []
  let waiter: ((frame: CanvasFrame | null) => void) | null = null
  let closed = false
  return {
    push(frame: CanvasFrame) {
      if (waiter) {
        const resolve = waiter
        waiter = null
        resolve(frame)
      } else {
        queue.push(frame)
      }
    },
    close() {
      closed = true
      if (waiter) {
        const resolve = waiter
        waiter = null
        resolve(null)
      }
    },
    stream(): Actions['follow'] {
      return () => ({
        send: vi.fn(),
        dispose: vi.fn(),
        end: vi.fn(),
        async *[Symbol.asyncIterator]() {
          while (!closed) {
            if (queue.length > 0) {
              yield queue.shift()!
              continue
            }
            const next = await new Promise<CanvasFrame | null>(resolve => { waiter = resolve })
            if (!next) return
            yield next
          }
        },
      })
    },
  }
}

describe('AgentBadge', () => {
  it('shows conversation and tool-call summary on hover and invokes locateConversation', async () => {
    const locate = vi.fn(async () => ({ ok: true as const }))
    render(<AgentBadge
      nodeId="node-1"
      attribution={{ author: 'agent', action: 'modified', seq: 4, sessionId: 'sess-alpha', callId: 'call-42' }}
      highlighted
      t={translate as never}
      onLocateConversation={locate}
    />)

    const badge = screen.getByRole('button', { name: 'Assistant editing' })
    expect(badge.getAttribute('data-highlighted')).toBe('true')
    expect(screen.queryByRole('tooltip')).toBeNull()

    fireEvent.mouseEnter(badge.parentElement!)
    const tooltip = screen.getByRole('tooltip')
    expect(tooltip.textContent).toContain('Modified by Agent')
    expect(tooltip.textContent).toContain('sess-alpha')
    expect(tooltip.textContent).toContain('call-42')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Locate in conversation' }))
      await Promise.resolve()
    })
    expect(locate).toHaveBeenCalledExactlyOnceWith({
      nodeId: 'node-1',
      author: 'agent',
      sessionId: 'sess-alpha',
      callId: 'call-42',
    })
    expect(screen.queryByRole('status')).toBeNull()

    fireEvent.keyDown(badge.parentElement!, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('shows plan run metadata and explicit feedback when target message cannot be located', async () => {
    const locate = vi.fn(async () => ({ ok: false as const, reason: 'not-found' as const }))
    render(<AgentBadge
      nodeId="node-plan"
      attribution={{ author: 'plan', action: 'created', seq: 2, planRunId: 'plan-run-7' }}
      t={translate as never}
      onLocateConversation={locate}
    />)

    const badge = screen.getByRole('button', { name: 'Plan' })
    fireEvent.focus(badge)
    const tooltip = screen.getByRole('tooltip')
    expect(tooltip.textContent).toContain('Created by Plan')
    expect(tooltip.textContent).toContain('plan-run-7')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Locate in conversation' }))
      await Promise.resolve()
    })
    expect(locate).toHaveBeenCalledExactlyOnceWith({
      nodeId: 'node-plan',
      author: 'plan',
      planRunId: 'plan-run-7',
    })
    expect(screen.getByRole('status').textContent).toBe('Could not find the source message in the conversation.')
  })

  it('keeps popover open across the continuous hover bridge from badge to locate button', async () => {
    const cssText = readFileSync(resolve(process.cwd(), 'hua/packages/client/ui-canvas/src/client/surface.module.css'), 'utf8')
    expect(cssText).toMatch(/\.badgePopoverSlot\s*\{[^}]*inset-block-end:\s*100%;[^}]*padding-block-end:\s*6px;/s)
    expect(cssText).toMatch(/\.badgePopoverSlot\[data-placement=bottom\]\s*\{[^}]*inset-block-start:\s*100%;[^}]*padding-block-start:\s*6px;/s)

    const locate = vi.fn(async () => ({ ok: true as const }))
    render(<AgentBadge
      nodeId="node-bridge"
      attribution={{ author: 'agent', action: 'modified', seq: 6, sessionId: 'sess-bridge', callId: 'call-bridge' }}
      t={translate as never}
      onLocateConversation={locate}
    />)

    const badge = screen.getByRole('button', { name: 'Agent' })
    const anchor = badge.parentElement!
    fireEvent.mouseEnter(anchor)

    const tooltip = screen.getByRole('tooltip')
    const slotBridge = tooltip.parentElement!
    expect(anchor.contains(slotBridge)).toBe(true)

    // Pointer leaves badge into the 6px bridge slot, then enters popover and locate button without leaving anchor
    fireEvent.mouseOut(badge, { relatedTarget: slotBridge })
    fireEvent.mouseOver(slotBridge, { relatedTarget: badge })
    expect(screen.queryByRole('tooltip')).not.toBeNull()

    const locateButton = screen.getByRole('button', { name: 'Locate in conversation' })
    fireEvent.mouseOut(slotBridge, { relatedTarget: locateButton })
    fireEvent.mouseOver(locateButton, { relatedTarget: slotBridge })
    expect(screen.queryByRole('tooltip')).not.toBeNull()

    await act(async () => {
      fireEvent.click(locateButton)
      await Promise.resolve()
    })
    expect(locate).toHaveBeenCalledExactlyOnceWith({
      nodeId: 'node-bridge',
      author: 'agent',
      sessionId: 'sess-bridge',
      callId: 'call-bridge',
    })

    // Leaving the anchor closes the popover
    fireEvent.mouseLeave(anchor, { relatedTarget: document.body })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('flips popover downward and start-aligned when available surface space above or left is insufficient', () => {
    const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    })

    let anchorTop = 70
    let anchorLeft = 220
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function mockRect(this: HTMLElement) {
      if (this.getAttribute('data-canvas-surface') === 'true') return rect(0, 0, 960, 600)
      if (this.getAttribute('role') === 'tooltip') return rect(0, 0, 240, 134)
      if (this.hasAttribute('data-placement')) return rect(0, 0, 240, 140)
      if (this.className.includes('badgeAnchor')) return rect(anchorLeft, anchorTop, 64, 22)
      return rect(0, 0, 0, 0)
    })
    onTestFinished(() => {
      spy.mockRestore()
    })

    render(<div data-canvas-surface="true">
      <AgentBadge
        nodeId="node-top-edge"
        attribution={{ author: 'agent', action: 'created', seq: 1, sessionId: 'sess-edge', callId: 'call-edge' }}
        t={translate as never}
        onLocateConversation={vi.fn(async () => ({ ok: true as const }))}
      />
    </div>)

    const anchor = screen.getByRole('button', { name: 'Agent' }).parentElement!
    fireEvent.mouseEnter(anchor)
    const slotNearTop = screen.getByRole('tooltip').parentElement!
    expect(slotNearTop.getAttribute('data-placement')).toBe('bottom')
    expect(slotNearTop.getAttribute('data-align')).toBe('end')

    fireEvent.mouseLeave(anchor)
    anchorTop = 340
    anchorLeft = 20
    fireEvent.mouseEnter(anchor)
    const slotNearLeft = screen.getByRole('tooltip').parentElement!
    expect(slotNearLeft.getAttribute('data-placement')).toBe('top')
    expect(slotNearLeft.getAttribute('data-align')).toBe('start')
  })
})

describe('Surface Agent origin highlight & badge lifecycle', () => {
  it('distinguishes person vs agent updates, auto-fades highlight, and jumps to conversation from hover', async () => {
    stubFlowViewport()
    vi.useFakeTimers()

    const host = new Y.Doc()
    const frames = createFrameQueue()
    onTestFinished(() => { frames.close(); host.destroy() })

    const canvasId = newCanvasId()
    const existingAgentId = newNodeId()
    addTextNode(host, existingAgentId, 'agent', 'Snapshot Agent', 'Loaded from snapshot', 0)

    const locateConversation = vi.fn(async () => ({ ok: true as const }))
    const actions: Actions = {
      changed: vi.fn(),
      snapshot: async () => ({ ok: true as const, value: { seq: 1, update: Y.encodeStateAsUpdate(host) } }),
      follow: frames.stream(),
      edit: vi.fn(async () => ({ ok: true as const, value: 99 })),
      onReset: () => () => {},
      locateConversation,
    }

    const view = render(<Surface canvasId={canvasId} actions={actions} images={imageService()} t={translate as never} />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    // Snapshot-loaded Agent node shows badge, but does NOT trigger transient highlight
    const snapshotCard = view.container.querySelector('[data-agent-origin="agent"]')
    expect(snapshotCard).not.toBeNull()
    expect(snapshotCard?.getAttribute('data-agent-highlighted')).toBeNull()

    // 1. Live person change: no badge, no highlight
    const personId = newNodeId()
    const v1 = Y.encodeStateVector(host)
    addTextNode(host, personId, 'person', 'Human Note', 'Typed by user', 320)
    const personUpdate = Buffer.from(Y.encodeStateAsUpdate(host, v1)).toString('base64')
    await act(async () => {
      frames.push({ seq: 2, update: personUpdate, origin: { author: 'person', clientId: 'client-1' } })
      await Promise.resolve()
      await Promise.resolve()
    })

    const nodesAfterPerson = Array.from(view.container.querySelectorAll('[data-node-id]'))
    const humanCard = nodesAfterPerson.find(el => el.textContent?.includes('Human Note'))
    expect(humanCard).toBeDefined()
    expect(humanCard?.getAttribute('data-agent-origin')).toBeNull()
    expect(humanCard?.getAttribute('data-agent-highlighted')).toBeNull()

    // 2. Live agent change: shows Agent badge AND transient highlight
    const agentId = newNodeId()
    const v2 = Y.encodeStateVector(host)
    addTextNode(host, agentId, 'agent', 'Agent Scene', 'Generated shot', 640)
    const agentUpdate = Buffer.from(Y.encodeStateAsUpdate(host, v2)).toString('base64')
    await act(async () => {
      frames.push({ seq: 3, update: agentUpdate, origin: { author: 'agent', sessionId: 'sess-live', callId: 'call-live-1' } })
      await Promise.resolve()
      await Promise.resolve()
    })

    const agentCard = Array.from(view.container.querySelectorAll('[data-node-id]')).find(el => el.textContent?.includes('Agent Scene'))
    expect(agentCard).toBeDefined()
    expect(agentCard?.getAttribute('data-agent-origin')).toBe('agent')
    expect(agentCard?.getAttribute('data-agent-highlighted')).toBe('true')
    expect(humanCard?.getAttribute('data-agent-highlighted')).toBeNull()

    // Hover badge on the newly created Agent node and jump to conversation
    const agentBadge = agentCard!.querySelector('button')!
    fireEvent.mouseEnter(agentBadge.parentElement!)
    const tooltip = screen.getByRole('tooltip')
    expect(tooltip.textContent).toContain('Created by Agent')
    expect(tooltip.textContent).toContain('sess-live')
    expect(tooltip.textContent).toContain('call-live-1')

    fireEvent.click(screen.getByRole('button', { name: 'Locate in conversation' }))
    expect(locateConversation).toHaveBeenCalledExactlyOnceWith({
      canvasId,
      nodeId: agentId,
      author: 'agent',
      sessionId: 'sess-live',
      callId: 'call-live-1',
    })

    // 3. Auto-fade after AGENT_HIGHLIGHT_DURATION_MS while keeping the badge
    await act(async () => {
      vi.advanceTimersByTime(AGENT_HIGHLIGHT_DURATION_MS)
    })
    expect(agentCard?.getAttribute('data-agent-highlighted')).toBeNull()
    expect(agentBadge.textContent).toBe('Agent')
    expect(agentCard?.getAttribute('data-agent-origin')).toBe('agent')

    // 4. Plan-origin live modification highlights the node, and a subsequent person edit clears its highlight
    const v3 = Y.encodeStateVector(host)
    const humanData = (host.getMap('nodes').get(personId) as Y.Map<unknown>).get('data') as Y.Map<unknown>
    humanData.set('title', 'Human Note (Planned)')
    const planUpdate = Buffer.from(Y.encodeStateAsUpdate(host, v3)).toString('base64')
    await act(async () => {
      frames.push({ seq: 4, update: planUpdate, origin: { author: 'plan', planRunId: 'plan-99' } })
      await Promise.resolve()
      await Promise.resolve()
    })
    const plannedCard = Array.from(view.container.querySelectorAll('[data-node-id]')).find(el => el.textContent?.includes('Human Note (Planned)'))
    expect(plannedCard?.getAttribute('data-agent-origin')).toBe('plan')
    expect(plannedCard?.getAttribute('data-agent-highlighted')).toBe('true')

    const v4 = Y.encodeStateVector(host)
    humanData.set('title', 'Human Note (Edited)')
    const personEditUpdate = Buffer.from(Y.encodeStateAsUpdate(host, v4)).toString('base64')
    await act(async () => {
      frames.push({ seq: 5, update: personEditUpdate, origin: { author: 'person', clientId: 'client-1' } })
      await Promise.resolve()
      await Promise.resolve()
    })
    const editedCard = Array.from(view.container.querySelectorAll('[data-node-id]')).find(el => el.textContent?.includes('Human Note (Edited)'))
    expect(editedCard?.getAttribute('data-agent-highlighted')).toBeNull()
    expect(editedCard?.getAttribute('data-agent-origin')).toBe('plan')
  })

  it('restores badge, hover summary, and locate action after reopening from snapshot without replaying highlight', async () => {
    stubFlowViewport()
    const host = new Y.Doc()
    const frames = createFrameQueue()
    onTestFinished(() => { frames.close(); host.destroy() })

    const canvasId = newCanvasId()
    const personModifiedId = newNodeId()
    addTextNode(host, personModifiedId, 'person', 'Human Refined', 'Edited by Agent earlier', 0)
    host.getMap<unknown>('nodeAttributions').set(personModifiedId, {
      author: 'agent',
      action: 'modified',
      seq: 5,
      sessionId: 'sess-persisted',
      callId: 'call-persisted-5',
    })

    const locateConversation = vi.fn(async () => ({ ok: true as const }))
    const actions: Actions = {
      changed: vi.fn(),
      snapshot: async () => ({ ok: true as const, value: { seq: 5, update: Y.encodeStateAsUpdate(host) } }),
      follow: frames.stream(),
      edit: vi.fn(async () => ({ ok: true as const, value: 6 })),
      onReset: () => () => {},
      locateConversation,
    }

    const view = render(<Surface canvasId={canvasId} actions={actions} images={imageService()} t={translate as never} />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    const card = view.container.querySelector('[data-agent-origin="agent"]')
    expect(card).not.toBeNull()
    expect(card?.getAttribute('data-agent-highlighted')).toBeNull()

    const badge = card!.querySelector('button')!
    fireEvent.mouseEnter(badge.parentElement!)
    const tooltip = screen.getByRole('tooltip')
    expect(tooltip.textContent).toContain('Modified by Agent')
    expect(tooltip.textContent).toContain('sess-persisted')
    expect(tooltip.textContent).toContain('call-persisted-5')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Locate in conversation' }))
      await Promise.resolve()
    })
    expect(locateConversation).toHaveBeenCalledExactlyOnceWith({
      canvasId,
      nodeId: personModifiedId,
      author: 'agent',
      sessionId: 'sess-persisted',
      callId: 'call-persisted-5',
    })
  })

  it('shows attribution, highlight, and locate on a video_generation node modified by Agent alongside a text node without duplicate static badges', async () => {
    stubFlowViewport()
    vi.useFakeTimers()

    const host = new Y.Doc()
    const frames = createFrameQueue()
    onTestFinished(() => { frames.close(); host.destroy() })

    const canvasId = newCanvasId()
    const textId = newNodeId()
    const videoId = newNodeId()
    addTextNode(host, textId, 'person', 'Script Beat', 'Opening dialogue', 0)
    const videoData = addVideoNode(host, videoId, 'person', 'Harbor Shot', 'Wide dawn shot', 320)

    const locateConversation = vi.fn(async () => ({ ok: true as const }))
    const actions: Actions = {
      changed: vi.fn(),
      snapshot: async () => ({ ok: true as const, value: { seq: 1, update: Y.encodeStateAsUpdate(host) } }),
      follow: frames.stream(),
      edit: vi.fn(async () => ({ ok: true as const, value: 2 })),
      onReset: () => () => {},
      locateConversation,
    }

    const view = render(<Surface canvasId={canvasId} actions={actions} images={imageService()} t={translate as never} />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    const textShell = view.container.querySelector(`[data-node-id="${textId}"]`)
    const videoShell = view.container.querySelector(`[data-node-id="${videoId}"]`)
    expect(textShell?.getAttribute('data-node-type')).toBe('text')
    expect(videoShell?.getAttribute('data-node-type')).toBe('video_generation')
    expect(textShell?.getAttribute('data-agent-origin')).toBeNull()
    expect(videoShell?.getAttribute('data-agent-origin')).toBeNull()

    // Agent modifies the video_generation node
    const v1 = Y.encodeStateVector(host)
    const promptText = videoData.get('prompt') as Y.Text
    promptText.delete(0, promptText.length)
    promptText.insert(0, 'Slow crane shot over misty harbor at sunrise')
    videoData.set('title', 'Harbor Shot (Agent Cut)')
    host.getMap<unknown>('nodeAttributions').set(videoId, {
      author: 'agent',
      action: 'modified',
      seq: 2,
      sessionId: 'sess-video-1',
      callId: 'call-video-7',
    })
    const agentUpdate = Buffer.from(Y.encodeStateAsUpdate(host, v1)).toString('base64')
    await act(async () => {
      frames.push({
        seq: 2,
        update: agentUpdate,
        origin: { author: 'agent', sessionId: 'sess-video-1', callId: 'call-video-7' },
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const updatedVideoShell = view.container.querySelector(`[data-node-id="${videoId}"]`)
    const updatedTextShell = view.container.querySelector(`[data-node-id="${textId}"]`)
    expect(updatedVideoShell?.getAttribute('data-agent-origin')).toBe('agent')
    expect(updatedVideoShell?.getAttribute('data-agent-highlighted')).toBe('true')
    expect(updatedVideoShell?.querySelector('article')?.getAttribute('aria-label')).toBe('Harbor Shot (Agent Cut)')
    expect(updatedVideoShell?.textContent).not.toContain('Slow crane shot over misty harbor at sunrise')
    expect(updatedTextShell?.getAttribute('data-agent-origin')).toBeNull()
    expect(updatedTextShell?.getAttribute('data-agent-highlighted')).toBeNull()
    // Ensure RegisteredNodeView's interactive badge does not duplicate VideoGenerationCard's static badge
    expect(updatedVideoShell?.querySelector('[data-testid="video-agent-badge"]')).toBeNull()

    const badgeButton = updatedVideoShell!.querySelector('button')!
    fireEvent.mouseEnter(badgeButton.parentElement!)
    const tooltip = screen.getByRole('tooltip')
    expect(tooltip.textContent).toContain('Modified by Agent')
    expect(tooltip.textContent).toContain('sess-video-1')
    expect(tooltip.textContent).toContain('call-video-7')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Locate in conversation' }))
      await Promise.resolve()
    })
    expect(locateConversation).toHaveBeenCalledExactlyOnceWith({
      canvasId,
      nodeId: videoId,
      author: 'agent',
      sessionId: 'sess-video-1',
      callId: 'call-video-7',
    })

    await act(async () => {
      vi.advanceTimersByTime(AGENT_HIGHLIGHT_DURATION_MS)
    })
    expect(updatedVideoShell?.getAttribute('data-agent-highlighted')).toBeNull()
    expect(updatedVideoShell?.getAttribute('data-agent-origin')).toBe('agent')
  })
})
