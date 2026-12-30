// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Position, ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { ModelKeySchema, type CanvasNode } from '@hua/contracts'
import { newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import { CanvasEdits } from '../src/client/editor-draft.ts'
import { createPendingNodeEditStore } from '../src/client/pending-edits.ts'
import { Mirror, type Card } from '../src/client/mirror.ts'
import {
  NodeUiRegistry,
  defaultMediaUrlFor,
  type CanvasNodeUiProps,
  type NodeUiDefinition,
} from '../src/client/node-registry.ts'
import {
  CanvasNodeProvider,
  ImageCard,
  RegisteredNodeView,
  TextNodeCard,
  UploadCard,
  buildNodeTypes,
  createDefaultNodeUiRegistry,
} from '../src/client/node-renderer.tsx'
import {
  VideoGenerationCard,
  formatVideoDuration,
  resolveVideoMediaId,
  videoNodeDefinition,
} from '../src/client/video-node.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const translate = (key: string): string => key

function makeVideoNode(overrides: {
  createdBy?: CanvasNode['createdBy']
  title?: string
  prompt?: string
  model?: string
  params?: Record<string, string | number | boolean>
  versions?: Array<{ taskId: ReturnType<typeof newGenTaskId>; mediaIds: ReturnType<typeof newMediaObjectId>[] }>
  selected?: { taskId: ReturnType<typeof newGenTaskId>; index: number }
} = {}): CanvasNode {
  return {
    id: newNodeId(),
    createdBy: overrides.createdBy ?? 'person',
    frame: { position: { x: 0, y: 0 }, size: { width: 300, height: 268 } },
    data: {
      nodeType: 'video_generation',
      title: overrides.title ?? 'Opening shot',
      prompt: overrides.prompt ?? '',
      ...(overrides.model ? { model: ModelKeySchema.parse(overrides.model) } : {}),
      params: overrides.params ?? {},
      mediaSlots: {},
      mediaView: {
        versions: overrides.versions ?? [],
        ...(overrides.selected ? { selected: overrides.selected } : {}),
      },
    },
  }
}

function addYTextNode(doc: Y.Doc, id: ReturnType<typeof newNodeId>, title: string, text: string) {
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
  frame.set('position', { x: 0, y: 0 })
  return data
}

function addYVideoNode(doc: Y.Doc, id: ReturnType<typeof newNodeId>, title: string, prompt: string) {
  const node = new Y.Map<unknown>()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', 'agent')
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
  frame.set('position', { x: 320, y: 0 })
  return data
}

function mockFlowNodeProps(card: Card): NodeProps<Card> {
  return {
    id: card.id,
    data: card.data,
    type: card.type ?? 'text',
    selected: false,
    dragging: false,
    isConnectable: true,
    zIndex: 0,
    positionAbsoluteX: card.position.x,
    positionAbsoluteY: card.position.y,
    draggable: true,
    selectable: true,
    deletable: false,
  }
}

describe('NodeUiRegistry', () => {
  it('registers built-in and custom B7 node definitions with idempotent disposers and notifications', () => {
    const registry = createDefaultNodeUiRegistry()
    expect(registry.has('text')).toBe(true)
    expect(registry.has('video_generation')).toBe(true)
    expect(registry.has('node_group')).toBe(true)
    expect(registry.has('node_group')).toBe(true)
    expect(registry.has('document_ref')).toBe(true)

    const listener = vi.fn()
    const unsubscribe = registry.subscribe(listener)

    const CustomShotCard = ({ node }: CanvasNodeUiProps) => <div>{node.data.title}</div>
    const customDef: NodeUiDefinition = {
      type: 'storyboard_shot',
      render: CustomShotCard,
      defaultSize: { w: 260, h: 140 },
      handles: () => [{ id: 'out', type: 'source', position: Position.Right }],
    }

    const dispose = registry.register(customDef)
    expect(registry.get('storyboard_shot')).toBe(customDef)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(Object.keys(buildNodeTypes(registry))).toEqual([
      'text', 'image_generation', 'local_upload', 'video_generation', 'node_group', 'node_group', 'document_ref', 'storyboard_shot',
    ])

    expect(() => registry.register(customDef)).toThrow(/already registered/)
    expect(() => registry.register({ ...customDef, type: '   ' })).toThrow(/non-empty/)

    dispose()
    dispose()
    expect(registry.has('storyboard_shot')).toBe(false)
    expect(listener).toHaveBeenCalledTimes(2)

    unsubscribe()
    registry.register(customDef)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('builds media URLs matching MediaStore variants including poster and thumb', () => {
    const id = newMediaObjectId()
    expect(defaultMediaUrlFor(id)).toBe(`/hua/media/${id}`)
    expect(defaultMediaUrlFor(id, 'poster')).toBe(`/hua/media/${id}?v=poster`)
    expect(defaultMediaUrlFor(id, 'thumb')).toBe(`/hua/media/${id}?v=thumb&rev=1`)
    expect(defaultMediaUrlFor(id, 'tail_frame')).toBe(`/hua/media/${id}?v=tail_frame`)
  })
})

describe('Per-node Y.Map subscription and React.memo isolation', () => {
  it('re-renders only the mutated node when Y.Map updates arrive in the mirror', () => {
    const doc = new Y.Doc()
    const mirror = new Mirror()
    const textId = newNodeId()
    const videoId = newNodeId()
    addYTextNode(doc, textId, 'Scene notes', 'Initial line')
    const videoData = addYVideoNode(doc, videoId, 'Hero shot', 'First draft')

    const initial = mirror.receive({ seq: 1, update: Y.encodeStateAsUpdate(doc) }, true)
    const textCard = initial.nodes.find(item => item.id === textId)!
    const videoCard = initial.nodes.find(item => item.id === videoId)!

    const textRenders = vi.fn()
    const videoRenders = vi.fn()

    const registry = new NodeUiRegistry()
    registry.register({
      type: 'text',
      defaultSize: { w: 280, h: 132 },
      handles: () => [],
      render: ({ node }) => {
        textRenders(node.data.nodeType === 'text' ? node.data.text : '')
        return <div data-testid="text-body">{node.data.nodeType === 'text' ? node.data.text : ''}</div>
      },
    })
    registry.register({
      type: 'video_generation',
      defaultSize: { w: 300, h: 268 },
      handles: () => [],
      render: props => {
        videoRenders(props.node.data.nodeType === 'video_generation' ? props.node.data.prompt : '')
        return <VideoGenerationCard {...props} />
      },
    })

    const textListener = vi.fn()
    const unsubText = mirror.subscribeNode(textId, textListener)

    render(
      <ReactFlowProvider>
        <CanvasNodeProvider value={{ mirror, registry, urlFor: defaultMediaUrlFor, t: translate }}>
          <RegisteredNodeView {...mockFlowNodeProps(textCard)} />
          <RegisteredNodeView {...mockFlowNodeProps(videoCard)} />
        </CanvasNodeProvider>
      </ReactFlowProvider>,
    )

    expect(textRenders).toHaveBeenCalledTimes(1)
    expect(videoRenders).toHaveBeenCalledTimes(1)
    expect(videoRenders).toHaveBeenLastCalledWith('First draft')

    act(() => {
      const promptText = videoData.get('prompt') as Y.Text
      promptText.delete(0, promptText.length)
      promptText.insert(0, 'Slow crane shot over misty harbor')
      const delta = Y.encodeStateAsUpdate(doc, Buffer.from(mirror.vector(), 'base64'))
      mirror.receive({ seq: 2, update: delta })
    })

    expect(videoRenders).toHaveBeenCalledTimes(2)
    expect(textRenders).toHaveBeenCalledTimes(1)
    expect(textListener).not.toHaveBeenCalled()
    expect(videoRenders).toHaveBeenLastCalledWith('Slow crane shot over misty harbor')

    unsubText()
    mirror.dispose()
    doc.destroy()
  })
})

describe('VideoGenerationCard', () => {
  it('renders empty state with a placeholder without a title bar', () => {
    const node = makeVideoNode({ title: 'Untitled clip', prompt: '   ' })
    const urlFor = vi.fn(defaultMediaUrlFor)

    const { container } = render(
      <VideoGenerationCard id={node.id} node={node} selected={false} urlFor={urlFor} t={translate} />,
    )

    const card = container.querySelector('article')!
    expect(card.dataset.state).toBe('empty')
    expect(card.dataset.agent).toBe('false')
    expect(card.getAttribute('aria-label')).toBe('Untitled clip')
    expect(screen.getByTestId('video-poster-placeholder').textContent).toBe('videoEmpty')
    expect(screen.queryByTestId('video-model-name')).toBeNull()
    expect(card.querySelector('header')).toBeNull()
    expect(screen.queryByTestId('video-duration-badge')).toBeNull()
    expect(screen.queryByTestId('video-agent-badge')).toBeNull()
    expect(urlFor).not.toHaveBeenCalled()
  })

  it('renders result state with poster urlFor(id, poster), duration and Agent badges without a model or prompt', () => {
    const task1 = newGenTaskId()
    const task2 = newGenTaskId()
    const media1 = newMediaObjectId()
    const media2 = newMediaObjectId()
    const longPrompt = 'Tracking shot following a red paper lantern drifting down a rain-slicked alley at midnight while neon reflections shimmer across wet cobblestones'
    const node = makeVideoNode({
      createdBy: 'agent',
      title: 'Midnight lantern',
      model: 'doubao-seedance-1-0-pro',
      prompt: longPrompt,
      params: { duration: 8 },
      versions: [
        { taskId: task1, mediaIds: [media1] },
        { taskId: task2, mediaIds: [media2] },
      ],
      selected: { taskId: task2, index: 0 },
    })
    const urlFor = vi.fn(defaultMediaUrlFor)

    const { container } = render(
      <VideoGenerationCard id={node.id} node={node} selected urlFor={urlFor} t={translate} />,
    )

    const card = container.querySelector('article')!
    expect(card.dataset.state).toBe('ready')
    expect(card.dataset.selected).toBe('true')
    expect(card.dataset.agent).toBe('true')
    expect(urlFor).toHaveBeenCalledWith(media2, 'poster')
    const img = screen.getByRole('img', { name: 'Midnight lantern' }) as HTMLImageElement
    expect(img.getAttribute('src')).toBe(`/hua/media/${media2}?v=poster`)
    expect(screen.getByTestId('video-duration-badge').textContent).toBe('0:08')
    expect(screen.queryByTestId('video-version-badge')).toBeNull()
    expect(screen.queryByTestId('video-model-name')).toBeNull()
    expect(screen.getByTestId('video-agent-badge').textContent).toBe('agentBadge')
    expect(card.textContent).not.toContain(longPrompt.slice(0, 20))

    vi.useFakeTimers()
    try {
      fireEvent.error(img)
      expect(screen.getByText('videoPosterLoading')).toBeTruthy()
      act(() => { vi.advanceTimersByTime(1000) })
      const retry = screen.getByRole('img', { name: 'Midnight lantern' })
      expect(retry).not.toBe(img)
      expect(retry.getAttribute('src')).toBe(img.getAttribute('src'))
      fireEvent.load(retry)
      expect(screen.queryByText('videoPosterLoading')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens the viewer from the play button only, so a click on the cover reaches the node', () => {
    const node = makeVideoNode({ title: 'Cover click', versions: [{ taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }] })
    const onOpenMedia = vi.fn(() => true)
    const onNodeClick = vi.fn()
    render(
      <div onClick={onNodeClick}>
        <VideoGenerationCard id={node.id} node={node} selected={false} urlFor={defaultMediaUrlFor} t={translate} onOpenMedia={onOpenMedia} />
      </div>,
    )

    fireEvent.click(screen.getByRole('img', { name: 'Cover click' }))
    expect(onNodeClick).toHaveBeenCalledTimes(1)
    expect(onOpenMedia).not.toHaveBeenCalled()

    const play = screen.getByRole('button', { name: 'Cover click' })
    expect(play.querySelector('[data-icon*="triangle-right-fill"]')).toBeTruthy()
    fireEvent.pointerDown(play)
    fireEvent.click(play)
    expect(onOpenMedia).toHaveBeenCalledTimes(1)
    expect(onNodeClick).toHaveBeenCalledTimes(1)
  })

  it('renders error state with alert message and preserves existing poster when available', () => {
    const node = makeVideoNode({
      title: 'Storm scene',
      model: 'veo-3',
      prompt: 'Lightning over ocean cliffs',
      params: { durationSeconds: 10 },
    })

    const { container, rerender } = render(
      <VideoGenerationCard
        id={node.id}
        node={node}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={translate}
        runtime={{ status: 'failed', error: 'Upstream timeout' }}
      />,
    )

    const card = container.querySelector('article')!
    expect(card.dataset.state).toBe('error')
    expect(screen.getByRole('alert').textContent).toBe('Upstream timeout')
    expect(screen.getByTestId('video-poster-placeholder').textContent).toBe('videoFailed')
    expect(screen.getByTestId('video-duration-badge').textContent).toBe('0:10')

    rerender(
      <VideoGenerationCard
        id={node.id}
        node={node}
        selected={false}
        urlFor={defaultMediaUrlFor}
        t={translate}
        runtime={{ status: 'running', durationMs: 65_000 }}
      />,
    )
    expect(screen.getByRole('status').textContent).toBe('running')
    expect(screen.getByTestId('video-duration-badge').textContent).toBe('1:05')
  })

  it('formats durations, resolves media versions and declares video handles', () => {
    expect(formatVideoDuration({}, 5_000)).toBe('0:05')
    expect(formatVideoDuration({ durationMs: 72_400 })).toBe('1:12')
    expect(formatVideoDuration({ duration: '12s' })).toBe('0:12')
    expect(formatVideoDuration({ duration: 'invalid' })).toBeUndefined()

    const taskId = newGenTaskId()
    const mediaId = newMediaObjectId()
    expect(resolveVideoMediaId({ versions: [{ taskId, mediaIds: [mediaId] }] })).toBe(mediaId)
    expect(resolveVideoMediaId({ versions: [] })).toBeUndefined()

    const node = makeVideoNode()
    expect(videoNodeDefinition.handles(node).map(item => item.id)).toEqual(['input', 'output'])
  })

  it.each(['keepPrompt', 'viewPrompt'])('keeps a text draft across external edits and blur until %s', choice => {
    const id = newNodeId()
    const onChangeNode = vi.fn()
    const edits = createPendingNodeEditStore()
    const card = (text: string, title = '备注') => (
      <CanvasEdits.Provider value={edits}>
        <TextNodeCard id={id} selected t={translate} urlFor={defaultMediaUrlFor} onChangeNode={onChangeNode}
          node={{
            id, createdBy: 'person',
            frame: { position: { x: 0, y: 0 }, size: { width: 224, height: 160 } },
            data: { nodeType: 'text', title, text },
          }} />
      </CanvasEdits.Provider>
    )
    const view = render(card(''))
    const field = screen.getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.focus(field)
    fireEvent.change(field, { target: { value: 'mine' } })
    view.rerender(card('mine'))
    view.rerender(card('AGENT'))
    expect(field.value).toBe('mine')
    expect(screen.getByText('AGENT')).toBeTruthy()
    fireEvent.change(field, { target: { value: '' } })
    fireEvent.blur(field)
    // A virtualized card leaves the viewport while the agent continues writing.
    view.rerender(<></>)
    view.rerender(card('latest', '新标题'))
    expect(screen.getByText('latest')).toBeTruthy()
    const restored = screen.getByRole<HTMLTextAreaElement>('textbox')
    expect(restored.value).toBe('')
    expect(onChangeNode).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: choice }))
    expect(screen.queryByRole('status')).toBeNull()
    if (choice === 'keepPrompt') {
      expect(onChangeNode).toHaveBeenLastCalledWith(id, { nodeType: 'text', title: '新标题', text: '' })
    } else {
      expect(restored.value).toBe('latest')
      expect(onChangeNode).toHaveBeenCalledTimes(1)
    }
  })

  it.each(['keepPrompt', 'viewPrompt'])('keeps the expanded text draft through a competing change until %s', choice => {
    const id = newNodeId()
    const onChangeNode = vi.fn()
    const card = (text: string) => <TextNodeCard id={id} selected t={translate} urlFor={defaultMediaUrlFor} onChangeNode={onChangeNode}
      node={{ id, createdBy: 'person', frame: { position: { x: 0, y: 0 }, size: { width: 224, height: 160 } },
        data: { nodeType: 'text', title: '备注', text } }} />
    const view = render(card('原文'))
    fireEvent.doubleClick(screen.getByText('备注'))
    const dialog = within(screen.getByRole('dialog'))
    const field = dialog.getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.change(field, { target: { value: '草稿' } })
    view.rerender(card('草稿'))
    view.rerender(card('助手修改'))
    fireEvent.change(field, { target: { value: '继续输入' } })
    view.rerender(card('最新版本'))
    expect(dialog.getByText('最新版本')).toBeTruthy()
    expect(onChangeNode).toHaveBeenCalledTimes(1)
    expect(field.value).toBe('继续输入')
    fireEvent.click(dialog.getByRole('button', { name: choice }))
    expect(onChangeNode).toHaveBeenCalledTimes(choice === 'keepPrompt' ? 2 : 1)
    expect(field.value).toBe(choice === 'keepPrompt' ? '继续输入' : '最新版本')
    if (choice === 'keepPrompt') {
      expect(onChangeNode).toHaveBeenLastCalledWith(id, expect.objectContaining({ text: '继续输入' }))
    } else {
      expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'keyboard_guide_edit_undo' }).disabled).toBe(true)
    }
  })

  it('edits text nodes inline when onChangeNode is supplied', () => {
    const id = newNodeId()
    const node: CanvasNode = {
      id,
      createdBy: 'person',
      frame: { position: { x: 0, y: 0 }, size: { width: 280, height: 160 } },
      data: { nodeType: 'text', title: '导演备注', text: '雨巷暖光' },
    }
    const onChangeNode = vi.fn()
    render(
      <TextNodeCard
        id={id}
        node={node}
        selected
        urlFor={defaultMediaUrlFor}
        t={translate}
        onChangeNode={onChangeNode}
      />,
    )
    const textarea = screen.getByRole('textbox', { name: '导演备注' })
    expect((textarea as HTMLTextAreaElement).value).toBe('雨巷暖光')
    fireEvent.change(textarea, { target: { value: '雨巷暖光与积水倒影' } })
    expect(onChangeNode).toHaveBeenCalledWith(id, {
      nodeType: 'text',
      title: '导演备注',
      text: '雨巷暖光与积水倒影',
    })
  })

  it('lets single click select upload and image nodes while double click or empty click triggers media actions', () => {
    const uploadId = newNodeId()
    const mediaId = newMediaObjectId()
    const populatedUpload: CanvasNode = {
      id: uploadId,
      createdBy: 'person',
      frame: { position: { x: 0, y: 0 }, size: { width: 390, height: 292 } },
      data: {
        nodeType: 'local_upload',
        title: 'scene.png',
        media: { mediaObjectId: mediaId, kind: 'image', mimeType: 'image/png', name: 'scene.png', width: 1280, height: 720 },
      },
    }
    const onNodeClick = vi.fn()
    const onOpenMedia = vi.fn(() => true)
    const onChooseUpload = vi.fn()
    const { rerender } = render(
      <div onClick={onNodeClick}>
        <UploadCard
          id={uploadId}
          node={populatedUpload}
          selected={false}
          urlFor={defaultMediaUrlFor}
          t={translate}
          onOpenMedia={onOpenMedia}
          onChooseUpload={onChooseUpload}
        />
      </div>,
    )

    const img = screen.getByRole('img', { name: 'scene.png' })
    fireEvent.click(img)
    expect(onNodeClick).toHaveBeenCalledTimes(1)
    expect(onOpenMedia).not.toHaveBeenCalled()

    fireEvent.doubleClick(img)
    expect(onOpenMedia).toHaveBeenCalledTimes(1)

    const emptyUpload: CanvasNode = {
      ...populatedUpload,
      data: { nodeType: 'local_upload', title: '空上传' },
    }
    rerender(
      <div onClick={onNodeClick}>
        <UploadCard
          id={uploadId}
          node={emptyUpload}
          selected={false}
          urlFor={defaultMediaUrlFor}
          t={translate}
          onChooseUpload={onChooseUpload}
        />
      </div>,
    )
    fireEvent.click(screen.getByRole('button', { name: /addLocalUpload/ }))
    expect(onChooseUpload).toHaveBeenCalledWith(uploadId)

    const genImageId = newNodeId()
    const genImageNode: CanvasNode = {
      id: genImageId,
      createdBy: 'person',
      frame: { position: { x: 0, y: 0 }, size: { width: 300, height: 268 } },
      data: {
        nodeType: 'image_generation',
        title: '定场画面',
        prompt: '雨夜',
        params: {},
        mediaSlots: {},
        mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [mediaId] }] },
      },
    }
    rerender(
      <div onClick={onNodeClick}>
        <ImageCard
          id={genImageId}
          node={genImageNode}
          selected={false}
          urlFor={defaultMediaUrlFor}
          t={translate}
          onOpenMedia={onOpenMedia}
        />
      </div>,
    )
    fireEvent.doubleClick(screen.getByRole('img', { name: '定场画面' }))
    expect(onOpenMedia).toHaveBeenCalledTimes(2)
  })
})
