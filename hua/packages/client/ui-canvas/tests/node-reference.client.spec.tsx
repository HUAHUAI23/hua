// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { newCanvasId, newMediaObjectId, newNodeId } from '@hua/ids'
import type { UserTextTransformContext } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  CANVAS_NODE_REFERENCE_SOURCE,
  CanvasNodeReference,
  canvasNodeReferenceRule,
  createCanvasNodeTriggerSource,
  extractCanvasNodeMentions,
  formatCanvasNodeMention,
  parseCanvasNodeMention,
  toCanvasNodeReferenceInsert,
} from '../src/client/node-reference.tsx'
import { Surface } from '../src/client/surface.tsx'
import type { Actions } from '../src/client/sync.ts'
import { imageService } from './images.client.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const dict: Record<string, string> = {
  preview: 'Node preview', add: 'Add text', title: 'Text', fit: 'Fit view',
  loading: 'Opening canvas…', empty: 'Add a text node to begin.',
  offline: 'Canvas disconnected.', retry: 'Reconnect', failed: 'Could not save the change.',
  input: 'Text for a new node', zoomIn: 'Zoom in', zoomOut: 'Zoom out',
  agentBadge: 'Agent', planBadge: 'Plan',
  sendToAgent: 'Send to Agent', mentionThisOnly: 'Mention this node only',
  nodeContextMenu: 'Node actions', selectionActions: 'Selected node actions',
  selectedCount: 'nodes selected',
  referenceFailed: 'Could not insert node reference into the conversation.',
  close: 'Close',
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

function addTextNode(doc: Y.Doc, id: string, title: string, text: string, x: number, y = 0) {
  const node = new Y.Map<unknown>()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', 'person')
  const data = new Y.Map<unknown>()
  node.set('data', data)
  data.set('nodeType', 'text')
  data.set('title', title)
  data.set('text', new Y.Text(text))
  const frame = new Y.Map<unknown>()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x, y })
}

function createStaticActions(
  update: Uint8Array,
  referenceNodes?: Actions['referenceNodes'],
): Actions {
  return {
    changed: vi.fn(),
    snapshot: vi.fn(async () => ({ ok: true as const, value: { seq: 1, update } })),
    follow: () => ({
      send: vi.fn(),
      dispose: vi.fn(),
      end: vi.fn(),
      async *[Symbol.asyncIterator]() {
        await new Promise(() => {})
      },
    }),
    edit: vi.fn(async () => ({ ok: true as const, value: 2 })),
    onReset: () => () => {},
    ...(referenceNodes ? { referenceNodes } : {}),
  }
}

describe('canvas node reference codec and session-log reconstruction', () => {
  it('picks a node by its stable ID when titles match', async () => {
    const insert = toCanvasNodeReferenceInsert({ nodeId: newNodeId(), title: '镜头' })
    const candidate = { name: insert.label, value: insert.ref }
    const source = createCanvasNodeTriggerSource({ candidates: async () => [candidate] })
    const session = { sessionId: SessionId('canvas') }
    const items = await source.candidates(session, {
      position: 'inline', query: '镜', signal: new AbortController().signal, drilled: false,
    })
    expect(source.onPick({
      session, candidate: items[0]!, position: 'inline', action: 'pick', via: 'menu',
      span: { start: 0, end: 2, draftRev: 1 },
    })).toEqual({ insert })
  })

  it('formats, parses, serializes, and reconstructs single and multi-node mentions', async () => {
    const firstId = newNodeId()
    const secondId = newNodeId()
    const insertA = toCanvasNodeReferenceInsert({ nodeId: firstId, title: '  开场 [分镜] \n 01 ' })
    const insertB = toCanvasNodeReferenceInsert({ nodeId: secondId, title: '   ' })

    expect(insertA).toEqual({
      source: CANVAS_NODE_REFERENCE_SOURCE,
      label: '开场 (分镜) 01',
      ref: `@[开场 (分镜) 01](node:${firstId})`,
      clipboardText: `@[开场 (分镜) 01](node:${firstId})`,
    })
    expect(insertB.label).toBe(secondId)
    expect(insertB.ref).toBe(`@[${secondId}](node:${secondId})`)

    const onOpenNode = vi.fn(() => true)
    const source = createCanvasNodeTriggerSource({ onOpenNode })
    const controller = new AbortController()
    const serializedA = await source.codec!.serialize(insertA.ref, controller.signal)
    const serializedB = await source.codec!.serialize(insertB.ref, controller.signal)
    expect(serializedA).toBe(insertA.ref)
    expect(source.codec!.clipboardText(insertA.ref)).toBe(insertA.clipboardText)
    expect(source.openReference?.({ sessionId: SessionId('sess-1') }, { ref: insertA.ref })).toBe(true)
    expect(onOpenNode).toHaveBeenCalledWith(firstId)

    // Reconstruct from persisted Session log user message text
    const persistedMessage = `请结合 ${serializedA} 和 ${serializedB} 生成过渡镜头`
    const extracted = extractCanvasNodeMentions(persistedMessage)
    expect(extracted).toHaveLength(2)
    expect(extracted[0]).toMatchObject({ nodeId: firstId, title: '开场 (分镜) 01' })
    expect(extracted[1]).toMatchObject({ nodeId: secondId, title: secondId })

    const emptyFacts: UserTextTransformContext = { read: () => undefined }
    const firstRuleMatch = canvasNodeReferenceRule.match(persistedMessage, 0, emptyFacts)
    expect(firstRuleMatch).toEqual({
      id: 'canvasNode',
      start: extracted[0]!.start,
      end: extracted[0]!.end,
      data: { nodeId: firstId, title: '开场 (分镜) 01' },
    })
    const secondRuleMatch = canvasNodeReferenceRule.match(persistedMessage, firstRuleMatch!.end, emptyFacts)
    expect(secondRuleMatch?.data).toEqual({ nodeId: secondId, title: secondId })
    expect(parseCanvasNodeMention(formatCanvasNodeMention({ nodeId: firstId, title: '镜头一' }))).toEqual({
      nodeId: firstId,
      title: '镜头一',
    })

    const { container } = render(
      <CanvasNodeReference
        node={{ id: 'canvasNode', start: 0, end: insertA.ref.length, data: { nodeId: firstId, title: '开场 (分镜) 01' } }}
        raw={insertA.ref}
      />,
    )
    const chip = container.querySelector(`[data-canvas-node-ref="${firstId}"]`)
    expect(chip).not.toBeNull()
    expect(chip?.textContent).toContain('开场 (分镜) 01')
    expect(chip?.getAttribute('title')).toBe(insertA.ref)
  })
})

describe('Surface node context menu and selection floating bar', () => {
  it('opens node context menu on right-click and inserts a stable node reference', async () => {
    stubFlowViewport()
    const doc = new Y.Doc()
    const nodeA = newNodeId()
    addTextNode(doc, nodeA, '开场镜头', '雨夜霓虹街道', 40, 40)
    const canvasId = newCanvasId()
    const referenceNodes = vi.fn(async () => ({ ok: true as const, count: 1, expanded: true }))
    const actions = createStaticActions(Y.encodeStateAsUpdate(doc), referenceNodes)

    render(
      <Surface
        canvasId={canvasId}
        actions={actions}
        images={imageService()}
        t={translate as never}
      />,
    )

    const card = await screen.findByText('开场镜头')
    const flowNode = card.closest('.react-flow__node')
    expect(flowNode).not.toBeNull()

    fireEvent.contextMenu(flowNode!, { clientX: 160, clientY: 140 })
    const menu = await screen.findByRole('menu', { name: 'Node actions' })
    expect(menu.getAttribute('data-target-node-id')).toBe(nodeA)

    const sendButton = screen.getByRole('menuitem', { name: /Send to Agent/ })
    await act(async () => {
      fireEvent.click(sendButton)
    })

    expect(referenceNodes).toHaveBeenCalledTimes(1)
    expect(referenceNodes).toHaveBeenCalledWith({
      canvasId,
      nodes: [{
        nodeId: nodeA,
        title: '开场镜头',
        nodeType: 'text',
        reference: toCanvasNodeReferenceInsert({ nodeId: nodeA, title: '开场镜头' }),
      }],
    })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('supports single and multi-node references via selection floating bar and context menu', async () => {
    stubFlowViewport()
    const doc = new Y.Doc()
    const nodeA = newNodeId()
    const nodeB = newNodeId()
    addTextNode(doc, nodeA, '分镜 A', '主角出场', 40, 40)
    addTextNode(doc, nodeB, '分镜 B', '特写镜头', 360, 40)
    const canvasId = newCanvasId()
    const referenceNodes = vi.fn<NonNullable<Actions['referenceNodes']>>(
      async () => ({ ok: true as const, count: 2, expanded: false }),
    )
    const actions = createStaticActions(Y.encodeStateAsUpdate(doc), referenceNodes)

    const onTopicChange = vi.fn<NonNullable<React.ComponentProps<typeof Surface>['onTopicChange']>>()
    render(
      <Surface
        canvasId={canvasId}
        onTopicChange={onTopicChange}
        actions={actions}
        images={imageService()}
        t={translate as never}
      />,
    )

    const cardA = (await screen.findByText('分镜 A')).closest('.react-flow__node')!
    const cardB = (await screen.findByText('分镜 B')).closest('.react-flow__node')!

    // Single select shows floating bar with node title
    fireEvent.click(cardA)
    const barSingle = await screen.findByRole('toolbar', { name: 'Selected node actions' })
    expect(barSingle.getAttribute('data-selected-count')).toBe('1')
    expect(barSingle.textContent).toContain('分镜 A')
    const topic = onTopicChange.mock.lastCall?.[0]
    expect(topic?.nodeId).toBe(nodeA)
    expect(topic?.mentionedIn(`请修改 @[旧标题](node:${nodeA})`)).toBe(true)
    expect(topic?.mentionedIn(`@[分镜 A](node:${nodeB})`)).toBe(false)

    // Multi-select second node while holding Shift (React Flow tracks multiSelectionKeyCode via keydown)
    fireEvent.keyDown(document, { key: 'Shift' })
    fireEvent.click(cardB, { shiftKey: true })
    fireEvent.keyUp(document, { key: 'Shift' })
    const barMulti = await screen.findByRole('toolbar', { name: 'Selected node actions' })
    expect(barMulti.getAttribute('data-selected-count')).toBe('2')
    expect(barMulti.textContent).toContain('2 nodes selected')

    // Click floating bar action -> sends both selected nodes
    await act(async () => {
      fireEvent.click(barMulti.querySelector('[data-action="reference-agent"]')!)
    })
    expect(referenceNodes).toHaveBeenCalledTimes(1)
    expect(referenceNodes.mock.calls[0]?.[0]).toEqual({
      canvasId,
      nodes: [
        {
          nodeId: nodeA,
          title: '分镜 A',
          nodeType: 'text',
          reference: toCanvasNodeReferenceInsert({ nodeId: nodeA, title: '分镜 A' }),
        },
        {
          nodeId: nodeB,
          title: '分镜 B',
          nodeType: 'text',
          reference: toCanvasNodeReferenceInsert({ nodeId: nodeB, title: '分镜 B' }),
        },
      ],
    })

    // Right-click within multi-selection offers both multi-node and single-node actions
    fireEvent.contextMenu(cardB, { clientX: 200, clientY: 160 })
    const singleOnly = await screen.findByRole('menuitem', { name: 'Mention this node only' })
    expect(screen.getByRole('menuitem', { name: /Send to Agent \(2\)/ })).toBeTruthy()
    await act(async () => {
      fireEvent.click(singleOnly)
    })
    expect(referenceNodes).toHaveBeenCalledTimes(2)
    expect(referenceNodes.mock.calls[1]?.[0]?.nodes.map(item => item.nodeId)).toEqual([nodeB])
  })

  it('dismisses context menu on Escape and reports insertion failure', async () => {
    stubFlowViewport()
    const doc = new Y.Doc()
    const nodeA = newNodeId()
    addTextNode(doc, nodeA, '失败测试节点', '内容', 40, 40)
    const canvasId = newCanvasId()
    const referenceNodes = vi.fn(async () => ({ ok: false as const, reason: 'insert-unavailable' as const }))
    const actions = createStaticActions(Y.encodeStateAsUpdate(doc), referenceNodes)

    render(
      <Surface
        canvasId={canvasId}
        actions={actions}
        images={imageService()}
        t={translate as never}
      />,
    )

    const card = (await screen.findByText('失败测试节点')).closest('.react-flow__node')!
    fireEvent.contextMenu(card, { clientX: 120, clientY: 120 })
    expect(await screen.findByRole('menu')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.contextMenu(card, { clientX: 120, clientY: 120 })
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: /Send to Agent/ }))
    })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Could not insert node reference')
  })
})

it.each(['submit', 'menu'])('binds a draft prompt to asset keys via %s', async entry => {
  stubFlowViewport()
  const canvasId = newCanvasId()
  const nodeId = newNodeId()
  const doc = new Y.Doc()
  const data = new Y.Map<unknown>(Object.entries({
    nodeType: 'image_generation', title: 'image', prompt: new Y.Text(''),
    params: {}, mediaSlots: {}, mediaView: { versions: [] },
  }))
  doc.getMap('nodes').set(nodeId, new Y.Map<unknown>(Object.entries({ id: nodeId, createdBy: 'person', data })))
  doc.getMap('nodeFrames').set(nodeId, new Y.Map<unknown>([['position', { x: 0, y: 0 }]]))
  const actions = createStaticActions(Y.encodeStateAsUpdate(doc))
  const edit = vi.spyOn(actions, 'edit').mockResolvedValue({ ok: true, value: { seq: 1, nodeId } })
  const updateNode = vi.fn().mockResolvedValue(2)
  const generation = {
    models: async () => [],
    listPromptAssets: vi.fn().mockResolvedValue([
      { name: '旧港口', refKey: 'scene_1', type: 'scene' },
      { name: '灯塔', refKey: 'scene_2', type: 'scene' },
      { name: '灯塔', refKey: 'prop_1', type: 'prop' },
    ]),
    updateNode,
    runNode: vi.fn(),
    cancelRun: vi.fn(),
    nodeRunStates: async () => [],
  }
  render(<Surface canvasId={canvasId} actions={actions} images={imageService()} generation={generation} t={translate as never} />)
  const input = await screen.findByLabelText('draftPrompt')
  const draft = input.closest('form')!
  const addButton = () => within(draft).getByRole('button', { name: 'newNode' })
  await vi.waitFor(() => { expect(addButton().hasAttribute('disabled')).toBe(false) })
  fireEvent.click(within(draft).getByRole('button', { name: 'expandPrompt' }))
  const editor = within(screen.getByRole('dialog'))
  fireEvent.change(editor.getByRole('textbox'), { target: { value: '@灯塔' } })
  expect(editor.getByRole('alert').textContent).toContain('@灯塔（场景） / @灯塔（道具）')
  fireEvent.click(editor.getByRole('button', { name: 'Close' }))
  expect((await screen.findByRole('alert')).textContent).toContain('@灯塔（场景） / @灯塔（道具）')
  fireEvent.submit(draft)
  expect(edit).not.toHaveBeenCalled()
  const expand = () => {
    fireEvent.click(within(draft).getByRole('button', { name: 'expandPrompt' }))
    return within(screen.getByRole('dialog'))
  }
  const multiline = expand()
  fireEvent.change(multiline.getByRole('textbox'), { target: { value: '@旧港口\nnight' } })
  fireEvent.click(multiline.getByRole('button', { name: 'Close' }))
  expect(input).toHaveProperty('value', '@旧港口\nnight')
  fireEvent.change(input, { target: { value: '@旧港口\nnight!' } })
  const reopened = expand()
  expect(reopened.getByRole('textbox')).toHaveProperty('value', '@旧港口\nnight!')
  fireEvent.click(reopened.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('alert')).toBeNull()
  if (entry === 'submit') {
    fireEvent.submit(draft)
  } else {
    fireEvent.click(addButton())
    fireEvent.click(screen.getByRole('menuitem', { name: /^image/ }))
  }
  await vi.waitFor(() => { expect(input).toHaveProperty('value', '') })
  expect(edit).toHaveBeenCalledWith(canvasId, expect.objectContaining({
    op: 'add_node', node: { nodeType: 'image_generation', title: 'image', prompt: '@scene_1\nnight!' },
  }))
  expect(updateNode).not.toHaveBeenCalled()
})

it('opens the image menu, restores focus on Escape and submits a canvas edit from either entry', async () => {
  stubFlowViewport()
  const canvasId = newCanvasId()
  const actions = createStaticActions(Y.encodeStateAsUpdate(new Y.Doc()))
  const images = imageService()
  const edit = vi.spyOn(actions, 'edit')
  const run = vi.spyOn(images, 'run')
  render(<Surface canvasId={canvasId} actions={actions} images={images} t={translate as never} />)
  const button = screen.getByRole('button', { name: 'newNode' })
  await vi.waitFor(() => { expect(button.hasAttribute('disabled')).toBe(false) })
  fireEvent.click(button)
  const item = screen.getByRole('menuitem', { name: /^image/ })
  expect(document.activeElement).toBe(item)
  fireEvent.keyDown(item, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(button)
  fireEvent.click(button)
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /^image/ })) })
  expect(edit).toHaveBeenCalledWith(canvasId, expect.objectContaining({ op: 'add_node', node: { nodeType: 'image_generation', title: 'image' } }))
  expect(screen.queryByText('Node preview')).toBeNull()
  expect(run).not.toHaveBeenCalled()
  const syncBadge = screen.getByRole('status', { name: 'synced' })
  expect(syncBadge.getAttribute('data-sync')).toBe('synced')
  expect(syncBadge.textContent).toBe('')
})

it('opens the same add menu from the toolbar, a pane right-click and a pane double-click', async () => {
  stubFlowViewport()
  const canvasId = newCanvasId()
  const actions = createStaticActions(Y.encodeStateAsUpdate(new Y.Doc()))
  const edit = vi.spyOn(actions, 'edit').mockResolvedValue({ ok: true, value: { seq: 2, nodeId: newNodeId() } })
  const view = render(<Surface canvasId={canvasId} actions={actions} images={imageService()} t={translate as never} />)
  const button = screen.getByRole('button', { name: 'newNode' })
  await vi.waitFor(() => { expect(button.hasAttribute('disabled')).toBe(false) })
  const pane = view.container.querySelector('.react-flow__pane')!
  const kinds = () => screen.getAllByRole('menuitem').map(item => item.getAttribute('data-node-kind'))
  const all = ['image_generation', 'video_generation', 'local_upload', 'audio', 'text', 'node_group', 'flow_group']

  fireEvent.click(button)
  expect(kinds()).toEqual(all)
  const items = screen.getAllByRole('menuitem')
  expect(document.activeElement).toBe(items[0])
  fireEvent.keyDown(items[0]!, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(items.at(-1))
  fireEvent.keyDown(items.at(-1)!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(items[0])
  fireEvent.keyDown(items[0]!, { key: 'End' })
  expect(document.activeElement).toBe(items.at(-1))
  fireEvent.keyDown(window, { key: 'Escape' })

  // With right-button panning, React Flow opens the menu on release without a drag.
  for (const type of ['mousedown', 'contextmenu', 'mouseup']) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 2, buttons: type === 'mouseup' ? 0 : 2, clientX: 200, clientY: 150,
    })
    Object.defineProperty(event, 'view', { value: window })
    fireEvent(pane, event)
  }
  expect(kinds()).toEqual(all)
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /^addVideo/ })) })
  expect(edit).toHaveBeenLastCalledWith(canvasId, expect.objectContaining({
    op: 'add_node', node: { nodeType: 'video_generation', title: 'addVideo' },
  }))

  fireEvent.doubleClick(pane, { clientX: 300, clientY: 200 })
  expect(kinds()).toEqual(all)
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /^addText/ })) })
  expect(edit).toHaveBeenLastCalledWith(canvasId, expect.objectContaining({ op: 'add_node', node: { nodeType: 'text', title: 'addText' } }))
  for (const [name, node] of [
    [/^addNodeGroup/, { nodeType: 'node_group', member: { nodeType: 'text', title: 'addText' } }],
    [/^addFlowGroup/, { nodeType: 'flow_group', member: { nodeType: 'image_generation', title: 'image' } }],
  ] as const) {
    fireEvent.doubleClick(pane, { clientX: 300, clientY: 200 })
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name })) })
    expect(edit).toHaveBeenLastCalledWith(canvasId, expect.objectContaining({ op: 'add_node', node }))
  }

  const toolbarEdits = edit.mock.calls.length
  fireEvent.click(button)
  fireEvent.click(screen.getByRole('menuitem', { name: /^addLocalUpload/ }))
  expect(view.container.querySelector('input[type="file"]')).toBeTruthy()
  expect(edit).toHaveBeenCalledTimes(toolbarEdits)
  fireEvent.doubleClick(button)
  expect(screen.queryByRole('menu')).toBeNull()
  expect(edit).toHaveBeenCalledTimes(toolbarEdits)
})

it('routes history shortcuts only from the focused canvas, preserving native text editing', async () => {
  stubFlowViewport()
  const canvasId = newCanvasId()
  const actions = createStaticActions(Y.encodeStateAsUpdate(new Y.Doc()))
  const edit = vi.spyOn(actions, 'edit')
  const view = render(<Surface canvasId={canvasId} actions={actions} images={imageService()} t={translate as never} />)
  await vi.waitFor(() => { expect(screen.getByRole('button', { name: 'newNode' }).hasAttribute('disabled')).toBe(false) })
  const surface = view.container.querySelector('[data-canvas-surface]')!
  expect(screen.queryByRole('textbox')).toBeNull()
  const field = surface.appendChild(document.createElement('input'))
  const undo = { key: 'z', ctrlKey: true }
  expect(fireEvent.keyDown(field, undo)).toBe(true)
  for (const key of [{ key: 'Backspace' }, { key: 'Delete' }, { key: 'a', metaKey: true }]) {
    expect(fireEvent.keyDown(field, key)).toBe(true)
  }
  expect(fireEvent.keyDown(document.body, undo)).toBe(true)
  expect(fireEvent.keyDown(surface, { ...undo, altKey: true })).toBe(true)
  expect(fireEvent.keyDown(surface, { ...undo, isComposing: true })).toBe(true)
  expect(edit).not.toHaveBeenCalled()
  await act(async () => { expect(fireEvent.keyDown(surface, undo)).toBe(false) })
  await act(async () => { expect(fireEvent.keyDown(surface, { key: 'Z', metaKey: true, shiftKey: true })).toBe(false) })
  expect(edit).toHaveBeenNthCalledWith(1, canvasId, 'undo')
  expect(edit).toHaveBeenNthCalledWith(2, canvasId, 'redo')
})

it('claims browser shortcuts only for focused canvas actions and duplicates once per press', async () => {
  stubFlowViewport()
  const doc = new Y.Doc()
  const id = newNodeId()
  addTextNode(doc, id, 'Selected', 'Body', 0)
  const canvasId = newCanvasId()
  const actions = createStaticActions(Y.encodeStateAsUpdate(doc))
  const edit = vi.spyOn(actions, 'edit')
  const view = render(<Surface canvasId={canvasId} actions={actions} images={imageService()} t={translate as never} />)
  const card = (await screen.findByText('Selected')).closest('.react-flow__node')!
  const surface = view.container.querySelector('[data-canvas-surface]')!
  const field = surface.appendChild(document.createElement('input'))
  const duplicate = { key: 'd', metaKey: true }
  expect(fireEvent.keyDown(surface, duplicate)).toBe(true)
  fireEvent.keyDown(card, { key: 'a', metaKey: true })
  for (const shortcut of [duplicate, { key: 'D', shiftKey: true }, { key: '+', metaKey: true }, { key: '-', ctrlKey: true }]) {
    expect(fireEvent.keyDown(field, shortcut)).toBe(true)
    expect(fireEvent.keyDown(surface, { ...shortcut, altKey: true })).toBe(true)
    expect(fireEvent.keyDown(surface, { ...shortcut, isComposing: true })).toBe(true)
  }
  expect(fireEvent.keyDown(surface, { ...duplicate, shiftKey: true })).toBe(true)
  expect(fireEvent.keyDown(surface, { ...duplicate, repeat: true })).toBe(false)
  expect(edit).not.toHaveBeenCalled()
  await act(async () => { expect(fireEvent.keyDown(surface, duplicate)).toBe(false) })
  expect(edit).toHaveBeenCalledOnce()
  expect(edit).toHaveBeenCalledWith(canvasId, { op: 'duplicate_nodes', nodeIds: [id] })
})

it('keeps undo and redo in order while earlier edits await acknowledgement', async () => {
  stubFlowViewport()
  const canvasId = newCanvasId()
  const actions = createStaticActions(Y.encodeStateAsUpdate(new Y.Doc()))
  const first = Promise.withResolvers<number>()
  const second = Promise.withResolvers<number>()
  const edit = vi.spyOn(actions, 'edit')
    .mockImplementationOnce(async () => ({ ok: true, value: await first.promise }))
    .mockImplementationOnce(async () => ({ ok: true, value: await second.promise }))
  const view = render(<Surface canvasId={canvasId} actions={actions} images={imageService()} t={translate as never} />)
  const button = screen.getByRole('button', { name: 'newNode' })
  await vi.waitFor(() => { expect(button.hasAttribute('disabled')).toBe(false) })
  const surface = view.container.querySelector('[data-canvas-surface]')!
  const undo = { key: 'z', ctrlKey: true }
  fireEvent.keyDown(surface, undo)
  expect(button.hasAttribute('disabled')).toBe(true)
  expect(fireEvent.keyDown(surface, { ...undo, shiftKey: true })).toBe(false)
  expect(fireEvent.keyDown(surface, undo)).toBe(false)
  expect(edit).toHaveBeenCalledTimes(1)
  await act(async () => { first.resolve(2) })
  expect(edit).toHaveBeenCalledTimes(2)
  await act(async () => { second.resolve(2) })
  expect(edit.mock.calls.map(([, operation]) => operation)).toEqual(['undo', 'redo', 'undo'])
})

it('selects visible cards and sends one removal for the whole selection', async () => {
  stubFlowViewport()
  const doc = new Y.Doc()
  const ids = [newNodeId(), newNodeId()]
  ids.forEach((id, index) => { addTextNode(doc, id, `Card ${index}`, 'Body', index * 320, 40) })
  const canvasId = newCanvasId()
  const actions = createStaticActions(Y.encodeStateAsUpdate(doc))
  const edit = vi.spyOn(actions, 'edit')
  const view = render(<Surface canvasId={canvasId} actions={actions} images={imageService()} t={translate as never} />)
  const card = (await screen.findByText('Card 0')).closest('.react-flow__node')!
  const surface = view.container.querySelector('[data-canvas-surface]')!
  fireEvent.keyDown(card, { key: 'a', metaKey: true })
  expect(view.container.querySelectorAll('.react-flow__node.selected')).toHaveLength(2)
  await act(async () => { fireEvent.keyDown(surface, { key: 'Backspace' }) })
  expect(edit).toHaveBeenCalledWith(canvasId, { op: 'remove_nodes', nodeIds: ids })
  expect(fireEvent.keyDown(surface, { key: 'y', ctrlKey: true })).toBe(true)
  await act(async () => { fireEvent.keyDown(surface, { key: 'z', ctrlKey: true, shiftKey: true }) })
  expect(edit).toHaveBeenLastCalledWith(canvasId, 'redo')
})

async function importFiles(files: File[]) {
  stubFlowViewport()
  const actions = createStaticActions(Y.encodeStateAsUpdate(new Y.Doc()))
  const edit = vi.spyOn(actions, 'edit')
  const view = render(<Surface canvasId={newCanvasId()} actions={actions} images={imageService()} t={translate as never} />)
  const button = screen.getByRole('button', { name: 'newNode' })
  await vi.waitFor(() => { expect(button.hasAttribute('disabled')).toBe(false) })
  return { edit, button, start: () => {
    fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files } })
  } }
}

it('exits loading and offers FFmpeg recovery without creating a node when video probing is unavailable', async () => {
  const { edit, button, start } = await importFiles([new File(['video'], 'clip.mp4', { type: 'video/mp4' })])
  vi.stubGlobal('fetch', async () => Response.json({ code: 'HUA_MEDIA_UNAVAILABLE' }, { status: 400 }))
  start()
  expect(screen.getByText('importingMedia')).toBeTruthy()
  expect((await screen.findByRole('alert')).textContent).toContain('mediaFfmpegUnavailable')
  expect(button.hasAttribute('disabled')).toBe(false)
  expect(edit).not.toHaveBeenCalled()
})

it('keeps a partial failure notice and reuses the first position after a rejected node write', async () => {
  const { edit, start } = await importFiles(['a.png', 'b.png'].map(name => new File(['png'], name, { type: 'image/png' })))
  vi.stubGlobal('fetch', async () => Response.json({ mediaObjectId: newMediaObjectId(), kind: 'image', mimeType: 'image/png' }))
  edit.mockRejectedValueOnce(new Error('write failed')).mockResolvedValueOnce({ ok: true, value: { seq: 1, nodeId: newNodeId() } })
  start()
  expect((await screen.findByRole('alert')).textContent).toContain('mediaWriteFailed')
  expect(edit).toHaveBeenCalledTimes(2)
  const first = edit.mock.calls[0]?.[1]
  if (!first || typeof first === 'string' || first.op !== 'add_node') throw new Error('Missing first upload')
  expect(edit.mock.calls[1]?.[1]).toMatchObject({ x: first.x, y: first.y, node: { title: 'b.png' } })
})
