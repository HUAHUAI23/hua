// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { ModelKeySchema } from '@hua/contracts'
import { newCanvasId, newMediaObjectId, newNodeId } from '@hua/ids'
import type { ComponentType } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { reconcileModelParams, validateModelParams } from '../src/model-params.ts'
import type {
  CancelCanvasRunRequest,
  CanvasFlowRunHandle,
  CanvasNodeRunStateUpdate,
  GenerationModelOption,
  ModelParamValidationResult,
  ModelParamValue,
  ReconcileModelParamsRequest,
  RunCanvasNodeRequest,
  UpdateCanvasNodeRequest,
  ValidateModelParamsRequest,
} from '../src/types.ts'
import { apply as applyCanvasClient } from '../src/client/index.ts'

vi.mock('@hua/ui-canvas/remote', () => ({ default: {} }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const translate = (key: string): string => key

const seedance20MiniModel: GenerationModelOption = {
  key: ModelKeySchema.parse('video/volcengine/doubao-seedance-2-0-mini-260328'),
  kind: 'video',
  displayName: 'Seedance 2.0 mini',
  hasConnection: true,
  ui: {
    defaults: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
    fields: [
      {
        key: 'durationSeconds',
        label: 'Duration',
        kind: 'select',
        section: 'basic',
        defaultValue: 5,
        options: [
          { label: 'Auto', value: '-1' },
          { label: '4s', value: '4' },
          { label: '5s', value: '5' },
          { label: '6s', value: '6' },
          { label: '15s', value: '15' },
        ],
      },
      {
        key: 'ratio',
        label: 'Ratio',
        kind: 'select',
        section: 'basic',
        defaultValue: '16:9',
        options: [
          { label: '16:9', value: '16:9' },
          { label: '9:16', value: '9:16' },
        ],
      },
      {
        key: 'resolution',
        label: 'Resolution',
        kind: 'select',
        section: 'basic',
        defaultValue: '720p',
        options: [
          { label: '480p', value: '480p' },
          { label: '720p', value: '720p' },
        ],
      },
    ],
  },
}

const seedance25NoConnectionModel: GenerationModelOption = {
  key: ModelKeySchema.parse('video/volcengine/doubao-seedance-2-5-260401'),
  kind: 'video',
  displayName: 'Seedance 2.5',
  hasConnection: false,
  ui: {
    defaults: { durationSeconds: -1, ratio: 'adaptive', resolution: '720p' },
    fields: [
      {
        key: 'durationSeconds',
        label: 'Duration',
        kind: 'select',
        section: 'basic',
        defaultValue: -1,
        options: [
          { label: 'Auto', value: '-1' },
          { label: '4s', value: '4' },
          { label: '5s', value: '5' },
          { label: '6s', value: '6' },
          { label: '20s', value: '20' },
        ],
      },
      {
        key: 'ratio',
        label: 'Ratio',
        kind: 'select',
        section: 'basic',
        defaultValue: 'adaptive',
        options: [
          { label: 'adaptive', value: 'adaptive' },
          { label: '16:9', value: '16:9' },
        ],
      },
      {
        key: 'resolution',
        label: 'Resolution',
        kind: 'select',
        section: 'basic',
        defaultValue: '720p',
        options: [
          { label: '720p', value: '720p' },
          { label: '1080p', value: '1080p' },
        ],
      },
    ],
  },
}

function addVideoNodeToDoc(
  doc: Y.Doc,
  nodeId: ReturnType<typeof newNodeId>,
  initial: {
    title: string
    prompt: string
    model: string
    params: Record<string, unknown>
    x?: number
    y?: number
  },
) {
  const node = new Y.Map<unknown>()
  doc.getMap('nodes').set(nodeId, node)
  node.set('id', nodeId)
  node.set('createdBy', 'person')
  const data = new Y.Map<unknown>()
  node.set('data', data)
  data.set('nodeType', 'video_generation')
  data.set('title', initial.title)
  data.set('prompt', new Y.Text(initial.prompt))
  data.set('model', initial.model)
  data.set('params', initial.params)
  data.set('mediaSlots', {})
  data.set('mediaView', { versions: [] })
  const frame = new Y.Map<unknown>()
  doc.getMap('nodeFrames').set(nodeId, frame)
  frame.set('position', { x: initial.x ?? 40, y: initial.y ?? 40 })
  frame.set('size', { width: 300, height: 268 })
}

function createYVideoDoc(nodeId: ReturnType<typeof newNodeId>, initial: {
  title: string
  prompt: string
  model: string
  params: Record<string, unknown>
}) {
  const doc = new Y.Doc()
  addVideoNodeToDoc(doc, nodeId, initial)
  return doc
}

function stubCanvasDom() {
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
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200,
    height: 800,
    top: 0,
    left: 0,
    right: 1200,
    bottom: 800,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })
}

async function mountRegisteredSlot(options: {
  doc: Y.Doc
  deltaDelayMs?: number
  onGenerationModels?: () => Promise<{ ok: true; value: GenerationModelOption[] }>
  onReconcileParams?: (req: ReconcileModelParamsRequest) => Promise<{ ok: true; value: Record<string, ModelParamValue> } | { ok: false; error: { message: string; code?: string } }>
  onValidateParams?: (req: ValidateModelParamsRequest) => Promise<{ ok: true; value: ModelParamValidationResult } | { ok: false; error: { message: string; code?: string } }>
  onNodeRunStates?: () => Promise<{ ok: true; value: CanvasNodeRunStateUpdate[] } | { ok: false; error: { message: string } }>
  onRunNode?: (
    req: RunCanvasNodeRequest,
    defaultRun: () => Promise<{ ok: true; value: CanvasFlowRunHandle }>,
  ) => Promise<{ ok: true; value: CanvasFlowRunHandle } | { ok: false; error: { message: string; code?: string } }>
  onCancelRun?: (req: CancelCanvasRunRequest) => Promise<{ ok: true; value: undefined }>
  onUpdateNode?: (
    req: UpdateCanvasNodeRequest,
    defaultApply: () => Promise<{ ok: true; value: number }>,
  ) => Promise<{ ok: true; value: number } | { ok: false; error: { message: string } }>
}) {
  stubCanvasDom()
  const { doc, deltaDelayMs = 0 } = options
  let seq = 1
  const deltaWaiters: Array<(frame: { seq: number; update: string }) => void> = []
  const pendingDeltas: Array<{ seq: number; update: string }> = []
  const updateNodeCalls: UpdateCanvasNodeRequest[] = []
  const pendingRunUpdates: CanvasNodeRunStateUpdate[] = []
  const runStateWaiters: Array<(update: CanvasNodeRunStateUpdate | null) => void> = []
  const timers = new Set<ReturnType<typeof setTimeout>>()

  const deliverDelta = (frame: { seq: number; update: string }) => {
    if (deltaWaiters.length > 0) {
      const waiters = deltaWaiters.splice(0, deltaWaiters.length)
      for (const resolve of waiters) resolve(frame)
    } else {
      pendingDeltas.push(frame)
    }
  }

  const applyExternalUpdate = (mutate: (targetDoc: Y.Doc) => void): number => {
    let encodedDelta: Uint8Array | undefined
    const onUpdate = (delta: Uint8Array) => { encodedDelta = delta }
    doc.on('update', onUpdate)
    try {
      doc.transact(() => {
        mutate(doc)
      })
    } finally {
      doc.off('update', onUpdate)
    }
    seq += 1
    if (encodedDelta) {
      deliverDelta({ seq, update: Buffer.from(encodedDelta).toString('base64') })
    }
    return seq
  }

  const pushRunUpdate = (update: CanvasNodeRunStateUpdate) => {
    pendingRunUpdates.push(update)
  }

  const flushRunUpdates = () => {
    while (pendingRunUpdates.length > 0 && runStateWaiters.length > 0) {
      const next = pendingRunUpdates.shift()
      const resolve = runStateWaiters.shift()
      if (next && resolve) resolve(next)
    }
  }

  let nextRunSeq = 1
  const runNodeSpy = vi.fn((req: RunCanvasNodeRequest) => {
    const defaultRun = () => {
      const id = `run-slot-${nextRunSeq++}`
      pendingRunUpdates.push({ nodeId: req.nodeId, runId: id, status: 'running' })
      return ok({ id })
    }
    return options.onRunNode ? options.onRunNode(req, defaultRun) : defaultRun()
  })
  const cancelRunSpy = vi.fn((req: CancelCanvasRunRequest) => (
    options.onCancelRun ? options.onCancelRun(req) : ok(undefined)
  ))

  const applyUpdateNode = (req: UpdateCanvasNodeRequest) => {
    updateNodeCalls.push(req)
    const defaultApply = () => {
      let encodedDelta: Uint8Array | undefined
      const onUpdate = (delta: Uint8Array) => { encodedDelta = delta }
      doc.on('update', onUpdate)
      try {
        doc.transact(() => {
          const rawNode = doc.getMap('nodes').get(req.nodeId) as Y.Map<unknown> | undefined
          const data = rawNode?.get('data') as Y.Map<unknown> | undefined
          if (!data) return
          if (req.prompt !== undefined) {
            const promptText = data.get('prompt')
            if (promptText instanceof Y.Text) {
              promptText.delete(0, promptText.length)
              promptText.insert(0, req.prompt)
            } else {
              data.set('prompt', new Y.Text(req.prompt))
            }
          }
          if (req.model !== undefined) {
            if (req.model === null) data.delete('model')
            else data.set('model', req.model)
          }
          if (req.params !== undefined) {
            data.set('params', req.params)
          }
        })
      } finally {
        doc.off('update', onUpdate)
      }
      seq += 1
      if (encodedDelta) {
        const frame = { seq, update: Buffer.from(encodedDelta).toString('base64') }
        if (deltaDelayMs > 0) {
          const timer = setTimeout(() => {
            timers.delete(timer)
            deliverDelta(frame)
          }, deltaDelayMs)
          timers.add(timer)
        } else {
          deliverDelta(frame)
        }
      }
      return ok(seq)
    }
    return options.onUpdateNode ? options.onUpdateNode(req, defaultApply) : defaultApply()
  }

  let registeredSlot: {
    inject: () => Record<string, unknown>
    component: ComponentType<Record<string, unknown>>
  } | undefined

  const remoteCanvas = {
    snapshot: () => ok({ seq, update: Y.encodeStateAsUpdate(doc) }),
    follow: (_target: unknown, _afterSeq: number, signal: AbortSignal) => ({
      send: () => {},
      dispose: () => {},
      async *[Symbol.asyncIterator]() {
        while (!signal.aborted) {
          const queued = pendingDeltas.shift()
          if (queued) {
            yield queued
            continue
          }
          const frame = await new Promise<{ seq: number; update: string } | null>(resolve => {
            const onAbort = () => { resolve(null) }
            signal.addEventListener('abort', onAbort, { once: true })
            deltaWaiters.push(next => {
              signal.removeEventListener('abort', onAbort)
              resolve(next)
            })
          })
          if (!frame) break
          yield frame
        }
      },
    }),
    edit: () => ok(seq),
  }

  const remoteCanvasImages = {
    models: () => ok([]),
    run: () => { throw new Error('Unused in video slot test') },
    read: () => { throw new Error('Unused in video slot test') },
    generationModels: () => (
      options.onGenerationModels
        ? options.onGenerationModels()
        : ok([seedance20MiniModel, seedance25NoConnectionModel])
    ),
    reconcileParams: (req: ReconcileModelParamsRequest) => {
      if (options.onReconcileParams) return options.onReconcileParams(req)
      const list = [seedance20MiniModel, seedance25NoConnectionModel]
      const target = list.find(item => item.key === req.model)
      return ok(target ? reconcileModelParams(req.params, target.ui) : {})
    },
    validateParams: (req: ValidateModelParamsRequest) => {
      if (options.onValidateParams) return options.onValidateParams(req)
      const list = [seedance20MiniModel, seedance25NoConnectionModel]
      const target = list.find(item => item.key === req.model)
      return ok(target ? validateModelParams(req.params, target.ui) : { valid: true, missingKeys: [], invalidKeys: [] })
    },
    updateNode: applyUpdateNode,
    runNode: runNodeSpy,
    cancelRun: cancelRunSpy,
    nodeRunStates: () => (
      options.onNodeRunStates
        ? options.onNodeRunStates()
        : ok([])
    ),
    followRuns: (_req: unknown, signal: AbortSignal) => ({
      async *[Symbol.asyncIterator]() {
        while (!signal.aborted) {
          const queued = pendingRunUpdates.shift()
          if (queued) {
            yield queued
            continue
          }
          const next = await new Promise<CanvasNodeRunStateUpdate | null>(resolve => {
            const onAbort = () => { resolve(null) }
            signal.addEventListener('abort', onAbort, { once: true })
            runStateWaiters.push(item => {
              signal.removeEventListener('abort', onAbort)
              resolve(item)
            })
          })
          if (!next) break
          yield next
        }
      },
    }),
  }

  const clientCtx = new Context()
  clientCtx.provide('locale', { register: () => () => {} } as never)
  clientCtx.provide('slots', {
    inject: (_name: string, fn: () => () => void) => fn(),
    register: (meta: { inject: () => Record<string, unknown> }, component: ComponentType<Record<string, unknown>>) => {
      registeredSlot = { inject: meta.inject, component }
      return () => {}
    },
  } as never)
  clientCtx.provide('remote', {
    $mount: async () => () => {},
    canvas: remoteCanvas,
    canvasImages: remoteCanvasImages,
  } as never)
  clientCtx.provide('remote.canvas', remoteCanvas as never)
  clientCtx.provide('remote.canvasImages', remoteCanvasImages as never)
  clientCtx.provide('remote.storyAssets', {} as never)
  clientCtx.provide('remote.documents', {} as never)

  const disposeClient = await applyCanvasClient(clientCtx)
  await waitFor(() => {
    expect(registeredSlot).toBeDefined()
  })

  return {
    SlotComponent: registeredSlot!.component,
    injectedProps: registeredSlot!.inject(),
    updateNodeCalls,
    runNodeSpy,
    applyExternalUpdate,
    cancelRunSpy,
    pushRunUpdate,
    flushRunUpdates,
    emitReset() {
      clientCtx.emit('connection/reset')
    },
    async dispose() {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      cleanup()
      await disposeClient()
      doc.destroy()
    },
  }
}

function ok<T>(value: T): Promise<{ ok: true; value: T }> {
  return Promise.resolve({ ok: true, value })
}

describe('hua.canvas.surface slot integration with generation bridge', () => {
  it('ignores a pending zoom end after the canvas and its window are gone', async () => {
    const harness = await mountRegisteredSlot({ doc: new Y.Doc() })
    try {
      const rendered = render(
        <harness.SlotComponent {...harness.injectedProps} canvasId={newCanvasId()} t={translate} />,
      )
      await screen.findByRole('status', { name: 'synced' })
      fireEvent.click(screen.getByTitle('zoomIn'))
      await screen.findByText('120%')
      vi.useFakeTimers()
      fireEvent.click(screen.getByTitle('zoomOut'))
      rendered.unmount()
      // Flush the focus change while the document still has its window.
      vi.advanceTimersByTime(0)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      vi.stubGlobal('window', undefined)
      vi.runOnlyPendingTimers()
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
      await harness.dispose()
    }
  })

  it('blocks both card and inspector when connection is missing, persists edits, shares run state across acceptance gap, and runs/cancels via bridge', async () => {
    stubCanvasDom()

    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const doc = createYVideoDoc(nodeId, {
      title: 'Rainy street shot',
      prompt: 'Neon reflections on wet asphalt',
      model: seedance20MiniModel.key,
      params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
    })

    let seq = 1
    const deltaWaiters: Array<(frame: { seq: number; update: string }) => void> = []
    const updateNodeCalls: UpdateCanvasNodeRequest[] = []
    const pendingRunUpdates: CanvasNodeRunStateUpdate[] = []
    const runStateWaiters: Array<(update: CanvasNodeRunStateUpdate | null) => void> = []
    const flushRunUpdates = () => {
      while (pendingRunUpdates.length > 0 && runStateWaiters.length > 0) {
        const next = pendingRunUpdates.shift()
        const resolve = runStateWaiters.shift()
        if (next && resolve) resolve(next)
      }
    }

    let nextRunSeq = 1
    let acceptedRunId: string | undefined
    const runNodeSpy = vi.fn((req: RunCanvasNodeRequest) => {
      const id = `run-slot-${nextRunSeq++}`
      acceptedRunId = id
      pendingRunUpdates.push({ nodeId: req.nodeId, runId: id, status: 'running' })
      return ok({ id })
    })
    const cancelRunSpy = vi.fn((req: CancelCanvasRunRequest) => {
      pendingRunUpdates.push({ nodeId, runId: req.runId, status: 'cancelled' })
      return ok(undefined)
    })

    const applyUpdateNode = (req: UpdateCanvasNodeRequest) => {
      updateNodeCalls.push(req)
      let encodedDelta: Uint8Array | undefined
      const onUpdate = (delta: Uint8Array) => { encodedDelta = delta }
      doc.on('update', onUpdate)
      try {
        doc.transact(() => {
          const rawNode = doc.getMap('nodes').get(req.nodeId) as Y.Map<unknown> | undefined
          const data = rawNode?.get('data') as Y.Map<unknown> | undefined
          if (!data) return
          if (req.prompt !== undefined) {
            const promptText = data.get('prompt')
            if (promptText instanceof Y.Text) {
              promptText.delete(0, promptText.length)
              promptText.insert(0, req.prompt)
            } else {
              data.set('prompt', new Y.Text(req.prompt))
            }
          }
          if (req.model !== undefined) {
            if (req.model === null) data.delete('model')
            else data.set('model', req.model)
          }
          if (req.params !== undefined) {
            data.set('params', req.params)
          }
        })
      } finally {
        doc.off('update', onUpdate)
      }
      seq += 1
      if (encodedDelta) {
        const frame = { seq, update: Buffer.from(encodedDelta).toString('base64') }
        const waiters = deltaWaiters.splice(0, deltaWaiters.length)
        for (const resolve of waiters) resolve(frame)
      }
      return ok(seq)
    }

    let registeredSlot: {
      inject: () => Record<string, unknown>
      component: ComponentType<Record<string, unknown>>
    } | undefined

    const remoteCanvas = {
      snapshot: () => ok({ seq, update: Y.encodeStateAsUpdate(doc) }),
      follow: (_target: unknown, _afterSeq: number, signal: AbortSignal) => ({
        send: () => {},
        dispose: () => {},
        async *[Symbol.asyncIterator]() {
          while (!signal.aborted) {
            const frame = await new Promise<{ seq: number; update: string } | null>(resolve => {
              const onAbort = () => { resolve(null) }
              signal.addEventListener('abort', onAbort, { once: true })
              deltaWaiters.push(next => {
                signal.removeEventListener('abort', onAbort)
                resolve(next)
              })
            })
            if (!frame) break
            yield frame
          }
        },
      }),
      edit: () => ok(seq),
    }

    const remoteCanvasImages = {
      models: () => ok([]),
      run: () => { throw new Error('Unused in video slot test') },
      read: () => { throw new Error('Unused in video slot test') },
      generationModels: () => ok([seedance20MiniModel, seedance25NoConnectionModel]),
      reconcileParams: (req: ReconcileModelParamsRequest) => {
        const target = [seedance20MiniModel, seedance25NoConnectionModel].find(item => item.key === req.model)
        return ok(target ? reconcileModelParams(req.params, target.ui) : {})
      },
      validateParams: (req: ValidateModelParamsRequest) => {
        const target = [seedance20MiniModel, seedance25NoConnectionModel].find(item => item.key === req.model)
        return ok(target ? validateModelParams(req.params, target.ui) : { valid: true, missingKeys: [], invalidKeys: [] })
      },
      updateNode: applyUpdateNode,
      runNode: runNodeSpy,
      cancelRun: cancelRunSpy,
      nodeRunStates: () => ok([]),
      followRuns: (_req: unknown, signal: AbortSignal) => ({
        async *[Symbol.asyncIterator]() {
          while (!signal.aborted) {
            const queued = pendingRunUpdates.shift()
            if (queued) {
              yield queued
              continue
            }
            const next = await new Promise<CanvasNodeRunStateUpdate | null>(resolve => {
              const onAbort = () => { resolve(null) }
              signal.addEventListener('abort', onAbort, { once: true })
              runStateWaiters.push(item => {
                signal.removeEventListener('abort', onAbort)
                resolve(item)
              })
            })
            if (!next) break
            yield next
          }
        },
      }),
    }

    const clientCtx = new Context()
    clientCtx.provide('locale', {
      register: () => () => {},
    } as never)
    clientCtx.provide('slots', {
      inject: (_name: string, fn: () => () => void) => fn(),
      register: (meta: { inject: () => Record<string, unknown> }, component: ComponentType<Record<string, unknown>>) => {
        registeredSlot = { inject: meta.inject, component }
        return () => {}
      },
    } as never)
    clientCtx.provide('remote', {
      $mount: async () => () => {},
      canvas: remoteCanvas,
      canvasImages: remoteCanvasImages,
    } as never)
    clientCtx.provide('remote.canvas', remoteCanvas as never)
    clientCtx.provide('remote.canvasImages', remoteCanvasImages as never)
    clientCtx.provide('remote.storyAssets', {} as never)
    clientCtx.provide('remote.documents', {} as never)

    const disposeClient = await applyCanvasClient(clientCtx)
    await waitFor(() => {
      expect(registeredSlot).toBeDefined()
    })

    const SlotComponent = registeredSlot!.component
    const injectedProps = registeredSlot!.inject()
    render(
      <SlotComponent
        {...injectedProps}
        canvasId={canvasId}
        focus={{ nodeId }}
        t={translate}
      />,
    )

    // Inspector opens for the focused video node and loads video models from the generation bridge.
    const inspector = await screen.findByTestId('generation-composer')
    const choices = await waitFor(() => {
      const buttons = inspector.querySelectorAll<HTMLButtonElement>('[data-model-key]')
      expect(Array.from(buttons, button => button.dataset.modelKey)).toEqual([seedance20MiniModel.key, seedance25NoConnectionModel.key])
      return buttons
    })

    // Switching to Seedance 2.5 (no enabled connection) shows noConnection and blocks BOTH inspector AND card.
    fireEvent.click(choices[1]!)
    await waitFor(() => {
      expect(within(inspector).getByTestId('inspector-no-connection').textContent).toBe('noConnection')
      expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
      expect(screen.getByTestId('video-card-no-connection').textContent).toBe('noConnection')
      expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(true)
    })

    // Clicking either inspector or card Run button must NOT trigger a flow run.
    fireEvent.click(within(inspector).getByTestId('node-run-button'))
    fireEvent.click(screen.getByTestId('video-card-run-button'))
    expect(runNodeSpy).not.toHaveBeenCalled()

    // Switch back to Seedance 2.0 mini (hasConnection: true), edit prompt and select numeric 6s duration.
    fireEvent.click(choices[0]!)
    await waitFor(() => {
      expect(within(inspector).queryByTestId('inspector-no-connection')).toBeNull()
      expect(screen.queryByTestId('video-card-no-connection')).toBeNull()
    })

    const promptInput = within(inspector).getByLabelText<HTMLTextAreaElement>('prompt')
    fireEvent.change(promptInput, { target: { value: 'Rainy street in Tokyo at midnight' } })
    await waitFor(() => {
      expect(within(inspector).getByLabelText<HTMLTextAreaElement>('prompt').value).toBe('Rainy street in Tokyo at midnight')
    })
    const durationSelect = within(inspector).getByLabelText<HTMLSelectElement>('durationSeconds')
    fireEvent.change(durationSelect, { target: { value: '6' } })

    await waitFor(() => {
      const promptEdit = updateNodeCalls.findLast(call => call.prompt !== undefined)
      const paramEdit = updateNodeCalls.at(-1)
      expect(promptEdit?.prompt).toBe('Rainy street in Tokyo at midnight')
      expect(promptEdit?.params).toBeUndefined()
      expect(paramEdit?.canvasId).toBe(canvasId)
      expect(paramEdit?.nodeId).toBe(nodeId)
      expect(paramEdit?.nodeType).toBe('video_generation')
      expect(paramEdit?.prompt).toBeUndefined()
      expect(paramEdit?.params?.durationSeconds).toBe(6)
    })

    // Clicking Run invokes Host runNode and keeps BOTH inspector and card busy before run-state events flush.
    const runButton = within(inspector).getByTestId<HTMLButtonElement>('node-run-button')
    expect(runButton.disabled).toBe(false)
    fireEvent.click(runButton)

    await waitFor(() => {
      expect(runNodeSpy).toHaveBeenCalledTimes(1)
      expect(runNodeSpy).toHaveBeenCalledWith({ canvasId, nodeId })
    })
    expect(acceptedRunId).toBeTruthy()

    await waitFor(() => {
      expect(within(inspector).queryByTestId('node-run-button')).toBeNull()
      expect(within(inspector).getByTestId<HTMLButtonElement>('node-cancel-button').disabled).toBe(false)
      expect(screen.queryByTestId('video-card-run-button')).toBeNull()
      expect(screen.getByTestId<HTMLButtonElement>('video-card-cancel-button').disabled).toBe(false)
    })

    // Flush the running event, then cancel from the card and verify cancelRun is invoked.
    flushRunUpdates()
    fireEvent.click(screen.getByTestId('video-card-cancel-button'))
    await waitFor(() => {
      expect(cancelRunSpy).toHaveBeenCalledWith({ runId: acceptedRunId })
    })
    flushRunUpdates()

    await waitFor(() => {
      expect(within(inspector).getByTestId('node-run-button')).toBeTruthy()
      expect(screen.getByTestId('video-card-run-button')).toBeTruthy()
    })

    cleanup()
    await disposeClient()
    doc.destroy()
  })

  it('isolates inspector state per node when switching focus before a pending runNode resolves', async () => {
    const canvasId = newCanvasId()
    const nodeA = newNodeId()
    const nodeB = newNodeId()
    const doc = new Y.Doc()
    addVideoNodeToDoc(doc, nodeA, {
      title: 'Shot A',
      prompt: 'City skyline at dusk',
      model: seedance20MiniModel.key,
      params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      x: 40,
      y: 40,
    })
    addVideoNodeToDoc(doc, nodeB, {
      title: 'Shot B',
      prompt: 'Quiet harbor at dawn',
      model: seedance20MiniModel.key,
      params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      x: 420,
      y: 40,
    })

    const deferredRunA = Promise.withResolvers<{ ok: true; value: { id: string } }>()
    const harness = await mountRegisteredSlot({
      doc,
      onRunNode: (req, defaultRun) => (req.nodeId === nodeA ? deferredRunA.promise : defaultRun()),
    })
    try {
      const { rerender } = render(
        <harness.SlotComponent
          {...harness.injectedProps}
          canvasId={canvasId}
          focus={{ nodeId: nodeA }}
          t={translate}
        />,
      )

      // Wait for Shot A inspector to load models and become runnable, then start A's run without resolving it yet.
      const inspectorA = await screen.findByTestId('generation-composer')
      await waitFor(() => {
        expect(inspectorA.getAttribute('aria-label')).toBe('Shot A')
        expect(within(inspectorA).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
      })
      fireEvent.click(within(inspectorA).getByTestId('node-run-button'))
      await waitFor(() => {
        expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)
        expect(harness.runNodeSpy).toHaveBeenCalledWith({ canvasId, nodeId: nodeA })
      })

      // Switch focus to idle Shot B while Shot A's runNode is still pending.
      rerender(
        <harness.SlotComponent
          {...harness.injectedProps}
          canvasId={canvasId}
          focus={{ nodeId: nodeB }}
          t={translate}
        />,
      )
      await waitFor(() => {
        const inspectorB = screen.getByTestId('generation-composer')
        expect(inspectorB.getAttribute('aria-label')).toBe('Shot B')
        expect(within(inspectorB).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
      })

      // Resolve Shot A's runNode after focus has moved to Shot B.
      deferredRunA.resolve(ok({ id: 'run-slot-1' }))
      await Promise.resolve()
      await Promise.resolve()

      // Shot B's inspector must stay idle and MUST NOT show Cancel for Shot A's run.
      const inspectorB = screen.getByTestId('generation-composer')
      expect(inspectorB.getAttribute('aria-label')).toBe('Shot B')
      expect(within(inspectorB).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
      expect(within(inspectorB).queryByTestId('node-cancel-button')).toBeNull()
      expect(harness.cancelRunSpy).not.toHaveBeenCalled()

      // Switching back to Shot A shows Shot A's accepted run with working Cancel.
      rerender(
        <harness.SlotComponent
          {...harness.injectedProps}
          canvasId={canvasId}
          focus={{ nodeId: nodeA }}
          t={translate}
        />,
      )
      await waitFor(() => {
        const backToA = screen.getByTestId('generation-composer')
        expect(backToA.getAttribute('aria-label')).toBe('Shot A')
        expect(within(backToA).getByTestId<HTMLButtonElement>('node-cancel-button').disabled).toBe(false)
      })
      fireEvent.click(within(screen.getByTestId('generation-composer')).getByTestId('node-cancel-button'))
      await waitFor(() => {
        expect(harness.cancelRunSpy).toHaveBeenCalledWith({ runId: 'run-slot-1' })
      })
    } finally {
      await harness.dispose()
    }
  })

  it('blocks resubmission on both inspector and card after cancelRun resolves until a terminal run state arrives', async () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const doc = createYVideoDoc(nodeId, {
      title: 'Cancel gap shot',
      prompt: 'Neon reflections on wet asphalt',
      model: seedance20MiniModel.key,
      params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
    })

    const harness = await mountRegisteredSlot({
      doc,
      onRunNode: async () => ok({ id: 'run-cancel-gap-1' }),
      onCancelRun: async () => ok(undefined),
    })
    try {
      render(
        <harness.SlotComponent
          {...harness.injectedProps}
          canvasId={canvasId}
          focus={{ nodeId }}
          t={translate}
        />,
      )

      const inspector = await screen.findByTestId('generation-composer')
      await waitFor(() => {
        expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
      })

      // Start run without pushing any followRuns updates.
      fireEvent.click(within(inspector).getByTestId('node-run-button'))
      await waitFor(() => {
        expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)
        expect(within(inspector).getByTestId<HTMLButtonElement>('node-cancel-button').disabled).toBe(false)
        expect(screen.getByTestId<HTMLButtonElement>('video-card-cancel-button').disabled).toBe(false)
      })

      // Request cancel from inspector; cancelRun resolves, but NO terminal status has arrived yet.
      fireEvent.click(within(inspector).getByTestId('node-cancel-button'))
      await waitFor(() => {
        expect(harness.cancelRunSpy).toHaveBeenCalledWith({ runId: 'run-cancel-gap-1' })
      })

      // Both inspector and card must stay busy (cancelling) and hide Run so a second billable run cannot start.
      await waitFor(() => {
        expect(within(inspector).getByTestId('inspector-status').textContent).toBe('cancelling')
        expect(within(inspector).queryByTestId('node-run-button')).toBeNull()
        expect(within(inspector).getByTestId<HTMLButtonElement>('node-cancel-button').disabled).toBe(true)
        expect(screen.queryByTestId('video-card-run-button')).toBeNull()
        expect(screen.getByTestId<HTMLButtonElement>('video-card-cancel-button').disabled).toBe(true)
      })
      expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)

      // Only after an authoritative terminal status arrives do Run buttons reappear.
      harness.pushRunUpdate({ nodeId, runId: 'run-cancel-gap-1', status: 'cancelled' })
      harness.flushRunUpdates()

      await waitFor(() => {
        expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
        expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
      })
    } finally {
      await harness.dispose()
    }
  })

  it('preserves consecutive prompt edits across delayed canvas deltas and flushes full prompt before running', async () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const doc = createYVideoDoc(nodeId, {
      title: 'Rainy street shot',
      prompt: 'Neon reflections on wet asphalt',
      model: seedance20MiniModel.key,
      params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
    })

    let promptAtRunTime: string | undefined
    const harness = await mountRegisteredSlot({
      doc,
      deltaDelayMs: 150,
      onRunNode: (req, defaultRun) => {
        const rawNode = doc.getMap('nodes').get(req.nodeId) as Y.Map<unknown> | undefined
        const data = rawNode?.get('data') as Y.Map<unknown> | undefined
        const promptText = data?.get('prompt')
        promptAtRunTime = promptText instanceof Y.Text
          ? promptText.toJSON()
          : typeof promptText === 'string'
            ? promptText
            : ''
        return defaultRun()
      },
    })
    try {
      render(
        <harness.SlotComponent
          {...harness.injectedProps}
          canvasId={canvasId}
          focus={{ nodeId }}
          t={translate}
        />,
      )

      const inspector = await screen.findByTestId('generation-composer')
      await waitFor(() => {
        expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
      })

      const promptInput = within(inspector).getByLabelText<HTMLTextAreaElement>('prompt')
      expect(promptInput.value).toBe('Neon reflections on wet asphalt')

      // Append 'a', then 50ms later append 'b' while the 150ms delta echo has not arrived yet.
      fireEvent.change(promptInput, { target: { value: `${promptInput.value}a` } })
      await new Promise(resolve => { setTimeout(resolve, 50) })
      expect(promptInput.value).toBe('Neon reflections on wet asphalta')

      fireEvent.change(promptInput, { target: { value: `${promptInput.value}b` } })
      expect(promptInput.value).toBe('Neon reflections on wet asphaltab')

      // Wait until both updateNode calls have been sent; second call must contain the full 'asphaltab'.
      await waitFor(() => {
        expect(harness.updateNodeCalls.length).toBe(2)
      })
      expect(harness.updateNodeCalls[0]?.prompt).toBe('Neon reflections on wet asphalta')
      expect(harness.updateNodeCalls[1]?.prompt).toBe('Neon reflections on wet asphaltab')

      // Even as the first delayed delta ('asphalta') arrives around 150ms, the textarea keeps 'asphaltab'.
      await new Promise(resolve => { setTimeout(resolve, 120) })
      expect(promptInput.value).toBe('Neon reflections on wet asphaltab')

      // Running immediately uses the full persisted prompt.
      fireEvent.click(within(inspector).getByTestId('node-run-button'))
      await waitFor(() => {
        expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)
      })
      expect(promptAtRunTime).toBe('Neon reflections on wet asphaltab')

      // After the second delayed delta settles, the textarea still holds 'asphaltab'.
      await new Promise(resolve => { setTimeout(resolve, 120) })
      expect(promptInput.value).toBe('Neon reflections on wet asphaltab')
    } finally {
      await harness.dispose()
    }
  })

  it.each([true, false])('blocks the video card until reference upload and save finish (saved=%s)', async saved => {
    const nodeId = newNodeId()
    const mediaObjectId = newMediaObjectId()
    const doc = createYVideoDoc(nodeId, {
      title: 'Reference', prompt: 'Harbor', model: seedance20MiniModel.key,
      params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
    })
    const upload = Promise.withResolvers<Response>()
    const save = Promise.withResolvers<undefined>()
    const harness = await mountRegisteredSlot({
      doc,
      async onUpdateNode(_request, apply) {
        await save.promise
        if (!saved) return { ok: false, error: { message: 'disk full' } }
        return apply()
      },
    })
    try {
      render(<harness.SlotComponent {...harness.injectedProps} canvasId={newCanvasId()} focus={{ nodeId }} t={translate} />)
      const card = await screen.findByTestId<HTMLButtonElement>('video-card-run-button')
      const dock = await screen.findByTestId<HTMLButtonElement>('node-run-button')
      await waitFor(() => { expect(card.disabled || dock.disabled).toBe(false) })
      vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(upload.promise)
      fireEvent.click(screen.getByRole('button', { name: 'videoReferencesMode' }))
      fireEvent.paste(screen.getByLabelText('prompt'), {
        clipboardData: { files: [new File(['image'], 'ref.png', { type: 'image/png' })] },
      })
      expect(card.disabled).toBe(true)
      expect(dock.disabled).toBe(true)
      fireEvent.click(card)
      expect(harness.updateNodeCalls).toHaveLength(0)
      expect(harness.runNodeSpy).not.toHaveBeenCalled()

      upload.resolve(Response.json({ kind: 'image', mimeType: 'image/png', mediaObjectId }))
      await waitFor(() => { expect(card.disabled).toBe(false) })
      fireEvent.click(card)
      expect(harness.runNodeSpy).not.toHaveBeenCalled()
      save.resolve(undefined)
      if (saved) {
        await waitFor(() => { expect(harness.runNodeSpy).toHaveBeenCalledTimes(1) })
        expect(harness.updateNodeCalls[0]?.mediaSlots).toMatchObject({
          referenceImages: [{ source: { type: 'media_object', mediaObjectId } }],
        })
      } else {
        await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('failed') })
        expect(harness.runNodeSpy).not.toHaveBeenCalled()
      }
    } finally {
      await harness.dispose()
    }
  })

  it('aborts run from both inspector and card when pending save fails, then runs after a successful save', async () => {
    for (const entry of ['inspector', 'card'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: 'Save failure guard',
        prompt: 'original',
        model: seedance20MiniModel.key,
        params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      })

      let releaseFirstWrite: (() => void) | undefined
      let writeAttempt = 0
      let promptAtRunTime: string | undefined
      const harness = await mountRegisteredSlot({
        doc,
        onUpdateNode: (_req, defaultApply) => {
          writeAttempt += 1
          if (writeAttempt === 1) {
            return new Promise(resolve => {
              releaseFirstWrite = () => {
                resolve({ ok: false, error: { message: 'disk full' } })
              }
            })
          }
          return defaultApply()
        },
        onRunNode: (req, defaultRun) => {
          const rawNode = doc.getMap('nodes').get(req.nodeId) as Y.Map<unknown> | undefined
          const data = rawNode?.get('data') as Y.Map<unknown> | undefined
          const promptText = data?.get('prompt')
          promptAtRunTime = promptText instanceof Y.Text
            ? promptText.toJSON()
            : typeof promptText === 'string'
              ? promptText
              : ''
          return defaultRun()
        },
      })

      try {
        const rendered = render(
          <harness.SlotComponent
            {...harness.injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        // Edit prompt from 'original' to 'replacement' while updateNode stays in-flight.
        const promptInput = within(inspector).getByLabelText<HTMLTextAreaElement>('prompt')
        fireEvent.change(promptInput, { target: { value: 'replacement' } })
        await waitFor(() => {
          expect(releaseFirstWrite).toBeDefined()
        })

        // Click Run from the tested entry before updateNode settles, then fail the write.
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )
        releaseFirstWrite?.()

        // Run must abort with zero runNode calls and surface the save failure message.
        await waitFor(() => {
          expect(
            entry === 'inspector'
              ? within(inspector).getByTestId('inspector-error').textContent
              : screen.getByRole('alert').textContent,
          ).toContain('failed')
        })
        expect(harness.runNodeSpy).toHaveBeenCalledTimes(0)

        // Re-edit to 'replacement' (second write succeeds) and click Run again: now runNode runs with 'replacement'.
        fireEvent.change(promptInput, { target: { value: 'replacement' } })
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )

        await waitFor(() => {
          expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)
        })
        expect(promptAtRunTime).toBe('replacement')
        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })

  it('ignores stale completion of an older run so both inspector and card stay on the newer run and cancel it', async () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const doc = createYVideoDoc(nodeId, {
      title: 'Stale run guard',
      prompt: 'Drone pan over harbor',
      model: seedance20MiniModel.key,
      params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
    })

    const harness = await mountRegisteredSlot({ doc })
    try {
      render(
        <harness.SlotComponent
          {...harness.injectedProps}
          canvasId={canvasId}
          focus={{ nodeId }}
          t={translate}
        />,
      )

      const inspector = await screen.findByTestId('generation-composer')
      await waitFor(() => {
        expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
      })

      // Push A queued -> B running -> A succeeded.
      harness.pushRunUpdate({ nodeId, runId: 'run-A', status: 'queued' })
      harness.pushRunUpdate({ nodeId, runId: 'run-B', status: 'running' })
      harness.pushRunUpdate({ nodeId, runId: 'run-A', status: 'succeeded' })
      harness.flushRunUpdates()

      // Both inspector and card must still reflect active run B, hiding Run buttons.
      await waitFor(() => {
        expect(within(inspector).getByTestId('inspector-status').textContent).toBe('running')
        expect(within(inspector).queryByTestId('node-run-button')).toBeNull()
        expect(screen.queryByTestId('video-card-run-button')).toBeNull()
        expect(within(inspector).getByTestId<HTMLButtonElement>('node-cancel-button').disabled).toBe(false)
        expect(screen.getByTestId<HTMLButtonElement>('video-card-cancel-button').disabled).toBe(false)
      })
      expect(harness.runNodeSpy).toHaveBeenCalledTimes(0)

      // Cancelling must target run-B, never stale run-A.
      fireEvent.click(screen.getByTestId('video-card-cancel-button'))
      await waitFor(() => {
        expect(harness.cancelRunSpy).toHaveBeenCalledTimes(1)
        expect(harness.cancelRunSpy).toHaveBeenCalledWith({ runId: 'run-B' })
      })
    } finally {
      await harness.dispose()
    }
  })

  it('blocks duplicate billing on unknown status in both inspector and card until explicitly confirmed', async () => {
    for (const entry of ['inspector', 'card'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: 'Unknown status guard',
        prompt: 'Lanterns drifting over river',
        model: seedance20MiniModel.key,
        params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      })

      const harness = await mountRegisteredSlot({
        doc,
        onRunNode: () => ok({ id: `run-unknown-${entry}-${harness.runNodeSpy.mock.calls.length}` }),
      })
      try {
        const rendered = render(
          <harness.SlotComponent
            {...harness.injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        // Trigger initial run (call #1).
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )
        await waitFor(() => {
          expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)
        })
        const firstRunId = `run-unknown-${entry}-1`

        // Deliver unknown outcome for the active run.
        harness.pushRunUpdate({ nodeId, runId: firstRunId, status: 'unknown' })
        harness.flushRunUpdates()

        // Both inspector and card must show unconfirmed warning and disable Run before confirmation.
        await waitFor(() => {
          expect(within(inspector).getByTestId('inspector-unknown-warning').textContent).toBe('unknownRetryWarning')
          expect(screen.getByTestId('video-card-unknown-warning').textContent).toBe('unknownRetryWarning')
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(true)
        })

        // Clicking Run before confirmation must not trigger a second billable call.
        fireEvent.click(within(inspector).getByTestId('node-run-button'))
        fireEvent.click(screen.getByTestId('video-card-run-button'))
        expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)

        // Confirm from the tested entry; both inspector and card unlock Run.
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-confirm-unknown-button')
            : screen.getByTestId('video-card-confirm-unknown-button'),
        )
        await waitFor(() => {
          expect(within(inspector).queryByTestId('inspector-unknown-warning')).toBeNull()
          expect(screen.queryByTestId('video-card-unknown-warning')).toBeNull()
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        // Now clicking Run submits the retry (call #2).
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )
        await waitFor(() => {
          expect(harness.runNodeSpy).toHaveBeenCalledTimes(2)
        })
        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })

  it('aborts pending run with zero submissions when canvas unmounts before a failing updateNode settles', async () => {
    for (const entry of ['inspector', 'card'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: 'Unmount save failure guard',
        prompt: 'original',
        model: seedance20MiniModel.key,
        params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      })

      let failWrite: (() => void) | undefined
      const harness = await mountRegisteredSlot({
        doc,
        onUpdateNode: () => new Promise(resolve => {
          failWrite = () => {
            resolve({ ok: false, error: { message: 'HUA_CANVAS_SAVE_FAILED: disk write error' } })
          }
        }),
      })
      try {
        const rendered = render(
          <harness.SlotComponent
            {...harness.injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        // Edit prompt from 'original' to 'replacement' and hold updateNode in flight.
        const promptInput = within(inspector).getByLabelText<HTMLTextAreaElement>('prompt')
        fireEvent.change(promptInput, { target: { value: 'replacement' } })
        await waitFor(() => {
          expect(failWrite).toBeDefined()
        })

        // Click Run from the tested entry, unmount the canvas, then fail the pending save.
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )
        rendered.unmount()
        failWrite?.()

        await new Promise(resolve => { setTimeout(resolve, 25) })
        expect(harness.runNodeSpy).toHaveBeenCalledTimes(0)
      } finally {
        await harness.dispose()
      }
    }
  })

  it('blocks run until nodeRunStates syncs on load and reconnect, offers retry on failure, and enforces unknown confirmation', async () => {
    for (const entry of ['inspector', 'card'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: 'Reopen unknown sync guard',
        prompt: 'Sunset over glass greenhouse',
        model: seedance20MiniModel.key,
        params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      })

      let resolveSync: ((result: { ok: true; value: CanvasNodeRunStateUpdate[] } | { ok: false; error: { message: string } }) => void) | undefined
      let syncCalls = 0
      const harness = await mountRegisteredSlot({
        doc,
        onNodeRunStates: () => {
          syncCalls += 1
          return new Promise(resolve => {
            resolveSync = resolve
          })
        },
      })
      try {
        const rendered = render(
          <harness.SlotComponent
            {...harness.injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(syncCalls).toBe(1)
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(true)
        })

        // Clicking Run while initial nodeRunStates is still pending must not submit.
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )
        expect(harness.runNodeSpy).toHaveBeenCalledTimes(0)

        // When nodeRunStates fails, show localized retry prompt and keep Run disabled.
        resolveSync?.({ ok: false, error: { message: 'Host unavailable' } })
        await waitFor(() => {
          expect(screen.getByTestId('run-state-sync-error').textContent).toContain('runStateSyncFailed')
          expect(within(inspector).getByTestId('inspector-run-state-sync-failed').textContent).toContain('runStateSyncFailed')
          expect(screen.getByTestId('video-card-run-state-sync-failed').textContent).toContain('runStateSyncFailed')
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(true)
        })

        // Click retry, then resolve with the prior unknown run snapshot.
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('inspector-retry-run-state-sync')
            : screen.getByTestId('video-card-retry-run-state-sync'),
        )
        await waitFor(() => {
          expect(syncCalls).toBe(2)
        })
        resolveSync?.({
          ok: true,
          value: [{ nodeId, runId: 'run-prev-unknown', status: 'unknown' }],
        })

        // After sync completes with unknown, both entries still block Run until confirmed.
        await waitFor(() => {
          expect(within(inspector).getByTestId('inspector-unknown-warning').textContent).toBe('unknownRetryWarning')
          expect(screen.getByTestId('video-card-unknown-warning').textContent).toBe('unknownRetryWarning')
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(true)
        })
        fireEvent.click(within(inspector).getByTestId('node-run-button'))
        fireEvent.click(screen.getByTestId('video-card-run-button'))
        expect(harness.runNodeSpy).toHaveBeenCalledTimes(0)

        // Trigger reconnect while confirmed state has not yet run: Run must stay blocked until resync completes.
        harness.emitReset()
        await waitFor(() => {
          expect(syncCalls).toBe(3)
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(true)
        })
        resolveSync?.({
          ok: true,
          value: [{ nodeId, runId: 'run-prev-unknown', status: 'unknown' }],
        })

        // Explicitly confirm risk from the tested entry, then Run submits once.
        await waitFor(() => {
          expect(within(inspector).getByTestId('node-confirm-unknown-button')).toBeDefined()
        })
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-confirm-unknown-button')
            : screen.getByTestId('video-card-confirm-unknown-button'),
        )
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )
        await waitFor(() => {
          expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)
        })
        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })

  it('disables both entries with localized noConnection when connection is unavailable and re-enables after recovery recheck', async () => {
    let hasConnection = false
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const doc = createYVideoDoc(nodeId, {
      title: 'Circuit open recovery',
      prompt: 'Wind across alpine meadow',
      model: seedance20MiniModel.key,
      params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
    })

    const harness = await mountRegisteredSlot({
      doc,
      onGenerationModels: () => ok([{ ...seedance20MiniModel, hasConnection }]),
    })
    try {
      const rendered = render(
        <harness.SlotComponent
          {...harness.injectedProps}
          canvasId={canvasId}
          focus={{ nodeId }}
          t={translate}
        />,
      )

      const inspector = await screen.findByTestId('generation-composer')
      await waitFor(() => {
        expect(within(inspector).getByTestId('inspector-no-connection').textContent).toBe('noConnection')
        expect(screen.getByTestId('video-card-no-connection').textContent).toBe('noConnection')
        expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
        expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(true)
      })

      // Recover the connection and trigger recheck; both entries clear the warning and re-enable Run.
      hasConnection = true
      fireEvent.click(within(inspector).getByTestId('inspector-recheck-connection'))

      await waitFor(() => {
        expect(within(inspector).queryByTestId('inspector-no-connection')).toBeNull()
        expect(screen.queryByTestId('video-card-no-connection')).toBeNull()
        expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
        expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
      })
      rendered.unmount()
    } finally {
      await harness.dispose()
    }
  })

  it('keeps newer live running state across both entries when an older initial nodeRunStates snapshot resolves later, and cancels only the live run', async () => {
    for (const entry of ['inspector', 'card'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: `Delayed snapshot race (${entry})`,
        prompt: 'Lanterns drifting down a quiet canal',
        model: seedance20MiniModel.key,
        params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      })

      let resolveSnapshot: ((result: ReturnType<typeof ok<CanvasNodeRunStateUpdate[]>>) => void) | undefined
      const harness = await mountRegisteredSlot({
        doc,
        onNodeRunStates: () => new Promise(resolve => {
          resolveSnapshot = resolve
        }),
      })
      try {
        const rendered = render(
          <harness.SlotComponent
            {...harness.injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(resolveSnapshot).toBeDefined()
        })

        // Live event B arrives before the initial snapshot resolves.
        harness.pushRunUpdate({
          nodeId,
          runId: 'run-b',
          status: 'running',
        })
        harness.flushRunUpdates()

        await waitFor(() => {
          expect(within(inspector).getByTestId('node-cancel-button')).toBeDefined()
          expect(screen.getByTestId('video-card-cancel-button')).toBeDefined()
        })

        // Delayed initial snapshot returns older settled run A.
        resolveSnapshot?.(ok([{
          nodeId,
          runId: 'run-a',
          status: 'succeeded',
        }]))

        // Both entries must keep pointing to live run B instead of re-enabling Run.
        await waitFor(() => {
          expect(within(inspector).queryByTestId('node-run-button')).toBeNull()
          expect(screen.queryByTestId('video-card-run-button')).toBeNull()
          expect(within(inspector).getByTestId('node-cancel-button')).toBeDefined()
          expect(screen.getByTestId('video-card-cancel-button')).toBeDefined()
        })

        expect(harness.runNodeSpy).toHaveBeenCalledTimes(0)

        // Cancelling from either entry must target run B exclusively.
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-cancel-button')
            : screen.getByTestId('video-card-cancel-button'),
        )
        await waitFor(() => {
          expect(harness.cancelRunSpy).toHaveBeenCalledTimes(1)
          expect(harness.cancelRunSpy).toHaveBeenCalledWith({ runId: 'run-b' })
        })

        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })

  it('blocks runNode when a live running event arrives while waiting for pending updateNode save in both inspector and card', async () => {
    for (const entry of ['inspector', 'card'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: `Save-in-flight running race (${entry})`,
        prompt: 'Original prompt',
        model: seedance20MiniModel.key,
        params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      })

      let resolveSave: (() => void) | undefined
      const harness = await mountRegisteredSlot({
        doc,
        onUpdateNode: (_req, defaultApply) => new Promise(resolve => {
          resolveSave = () => { resolve(defaultApply()) }
        }),
      })
      try {
        const rendered = render(
          <harness.SlotComponent
            {...harness.injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        fireEvent.change(within(inspector).getByRole('textbox'), {
          target: { value: 'Edited prompt awaiting save' },
        })
        await waitFor(() => {
          expect(resolveSave).toBeDefined()
        })

        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )

        // While updateNode is still pending, another initiator starts run B.
        harness.pushRunUpdate({
          nodeId,
          runId: 'run-b',
          status: 'running',
          createdAt: 200,
          updatedAt: 200,
        })
        harness.flushRunUpdates()

        // Complete the pending save; runNode must NOT be called because B is already running.
        resolveSave?.()

        await waitFor(() => {
          expect(within(inspector).getByTestId('node-cancel-button')).toBeDefined()
          expect(screen.getByTestId('video-card-cancel-button')).toBeDefined()
        })
        expect(harness.runNodeSpy).toHaveBeenCalledTimes(0)

        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-cancel-button')
            : screen.getByTestId('video-card-cancel-button'),
        )
        await waitFor(() => {
          expect(harness.cancelRunSpy).toHaveBeenCalledTimes(1)
          expect(harness.cancelRunSpy).toHaveBeenCalledWith({ runId: 'run-b' })
        })

        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })

  it('blocks runNode when live unknown or reconnect snapshot unknown arrives while waiting for updateNode save, until user confirms and retries', async () => {
    for (const source of ['live-unknown', 'reconnect-unknown'] as const) {
      for (const entry of ['inspector', 'card'] as const) {
        const canvasId = newCanvasId()
        const nodeId = newNodeId()
        const doc = createYVideoDoc(nodeId, {
          title: `Save-in-flight ${source} (${entry})`,
          prompt: 'Original prompt',
          model: seedance20MiniModel.key,
          params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
        })

        let resolveSave: (() => void) | undefined
        let snapshotCalls = 0
        const harness = await mountRegisteredSlot({
          doc,
          onUpdateNode: (_req, defaultApply) => new Promise(resolve => {
            resolveSave = () => { resolve(defaultApply()) }
          }),
          onNodeRunStates: () => {
            snapshotCalls += 1
            if (source === 'reconnect-unknown' && snapshotCalls >= 2) {
              return ok([{
                nodeId,
                runId: 'run-b-unknown',
                status: 'unknown',
                createdAt: 300,
                updatedAt: 300,
              }])
            }
            return ok([])
          },
        })
        try {
          const rendered = render(
            <harness.SlotComponent
              {...harness.injectedProps}
              canvasId={canvasId}
              focus={{ nodeId }}
              t={translate}
            />,
          )

          const inspector = await screen.findByTestId('generation-composer')
          await waitFor(() => {
            expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
            expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
          })

          fireEvent.change(within(inspector).getByRole('textbox'), {
            target: { value: 'Edited prompt awaiting save' },
          })
          await waitFor(() => {
            expect(resolveSave).toBeDefined()
          })

          fireEvent.click(
            entry === 'inspector'
              ? within(inspector).getByTestId('node-run-button')
              : screen.getByTestId('video-card-run-button'),
          )

          if (source === 'live-unknown') {
            harness.pushRunUpdate({
              nodeId,
              runId: 'run-b-unknown',
              status: 'unknown',
              createdAt: 300,
              updatedAt: 300,
            })
            harness.flushRunUpdates()
          } else {
            harness.emitReset()
            await waitFor(() => {
              expect(snapshotCalls).toBe(2)
            })
          }

          // Finish save: runNode must NOT be submitted without explicit user confirmation.
          resolveSave?.()

          await waitFor(() => {
            expect(within(inspector).getByTestId('node-confirm-unknown-button')).toBeDefined()
            expect(screen.getByTestId('video-card-confirm-unknown-button')).toBeDefined()
            expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
            expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(true)
          })
          expect(harness.runNodeSpy).toHaveBeenCalledTimes(0)

          // Confirming unknown enables Run without auto-submitting.
          fireEvent.click(
            entry === 'inspector'
              ? within(inspector).getByTestId('node-confirm-unknown-button')
              : screen.getByTestId('video-card-confirm-unknown-button'),
          )
          await waitFor(() => {
            expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
            expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
          })
          expect(harness.runNodeSpy).toHaveBeenCalledTimes(0)

          // Explicit second run click submits once.
          fireEvent.click(
            entry === 'inspector'
              ? within(inspector).getByTestId('node-run-button')
              : screen.getByTestId('video-card-run-button'),
          )
          await waitFor(() => {
            expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)
          })

          rendered.unmount()
        } finally {
          await harness.dispose()
        }
      }
    }
  })

  it('keeps the newer run B active on both card and inspector when run A receipt resolves late, cancels only B and receives B terminal state', async () => {
    for (const action of ['cancel-inspector', 'cancel-card', 'settle-b'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: `Late receipt (${action})`,
        prompt: 'A quiet harbor at sunrise',
        model: seedance20MiniModel.key,
        params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      })

      let resolveRunA: ((res: { ok: true; value: CanvasFlowRunHandle }) => void) | undefined
      const liveSink: { push?: (update: CanvasNodeRunStateUpdate) => void } = {}
      let clock = 2_000
      let seq = 0
      const runStates = new Map<string, { nodeId: typeof nodeId; status: 'running' | 'cancelled' | 'succeeded'; createdAt: number; updatedAt: number }>()
      const latestByNode = new Map<string, string>()

      const startFlowRun = (targetNodeId: typeof nodeId) => {
        const id = `slot-run-${++seq}`
        const now = ++clock
        runStates.set(id, { nodeId: targetNodeId, status: 'running', createdAt: now, updatedAt: now })
        latestByNode.set(targetNodeId, id)
        liveSink.push?.({ nodeId: targetNodeId, runId: id, status: 'running', createdAt: now, updatedAt: now })
        return { id, createdAt: now }
      }

      const finishFlowRun = (runId: string, status: 'cancelled' | 'succeeded') => {
        const entry = runStates.get(runId)
        if (!entry) return
        const now = ++clock
        entry.status = status
        entry.updatedAt = now
        liveSink.push?.({ nodeId: entry.nodeId, runId, status, createdAt: entry.createdAt, updatedAt: now })
      }

      const cancelledRunIds: string[] = []
      let runAId: string | undefined
      let runACreatedAt: number | undefined

      const harness = await mountRegisteredSlot({
        doc,
        onRunNode: req => {
          const runA = startFlowRun(req.nodeId)
          runAId = runA.id
          runACreatedAt = runA.createdAt
          return new Promise(resolve => {
            resolveRunA = resolve
          })
        },
        onCancelRun: async req => {
          cancelledRunIds.push(req.runId)
          finishFlowRun(req.runId, 'cancelled')
          return ok(undefined)
        },
      })
      liveSink.push = update => {
        harness.pushRunUpdate(update)
        harness.flushRunUpdates()
      }

      try {
        const rendered = render(
          <harness.SlotComponent
            {...harness.injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        // Initiate A; receipt stays deferred while A running is already pushed by live updates.
        fireEvent.click(within(inspector).getByTestId('node-run-button'))
        await waitFor(() => {
          expect(resolveRunA).toBeDefined()
        })

        // Another initiator starts a newer run B on the same node before A's receipt returns.
        const runB = startFlowRun(nodeId)
        expect(latestByNode.get(nodeId)).toBe(runB.id)

        // Now deliver A's late receipt.
        resolveRunA?.({
          ok: true,
          value: {
            id: runAId!,
            ...(runACreatedAt !== undefined ? { createdAt: runACreatedAt } : {}),
          },
        })

        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-cancel-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-cancel-button').disabled).toBe(false)
        })

        if (action === 'settle-b') {
          finishFlowRun(runB.id, 'succeeded')
          await waitFor(() => {
            expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
            expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
          })
          expect(cancelledRunIds).toEqual([])
        } else {
          fireEvent.click(
            action === 'cancel-inspector'
              ? within(inspector).getByTestId('node-cancel-button')
              : screen.getByTestId('video-card-cancel-button'),
          )
          await waitFor(() => {
            expect(cancelledRunIds).toEqual([runB.id])
          })
          // B is cancelled; A must NOT have been cancelled.
          expect(runStates.get(runB.id)?.status).toBe('cancelled')
          expect(runStates.get(runAId!)?.status).toBe('running')
          await waitFor(() => {
            expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
            expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
          })
        }

        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })

  it('writes only prompt on prompt edit and preserves untouched JSON fields on param edit', async () => {
    const canvasId = newCanvasId()
    const nodeId = newNodeId()
    const initialParams = {
      durationSeconds: 5,
      ratio: '16:9',
      resolution: '720p',
      tags: ['cinema', 'wide'],
      meta: { seed: 42, flags: [true, null] },
      optionalNull: null,
    }
    const doc = createYVideoDoc(nodeId, {
      title: 'JSON Params Node',
      prompt: 'Initial prompt',
      model: seedance20MiniModel.key,
      params: initialParams,
    })

    const harness = await mountRegisteredSlot({ doc })
    try {
      const rendered = render(
        <harness.SlotComponent
          {...harness.injectedProps}
          canvasId={canvasId}
          focus={{ nodeId }}
          t={translate}
        />,
      )

      const inspector = await screen.findByTestId('generation-composer')
      await waitFor(() => {
        expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
      })

      // 1. Prompt edit must send ONLY prompt (no params overwrite).
      fireEvent.change(within(inspector).getByRole('textbox'), {
        target: { value: 'Updated prompt only' },
      })
      await waitFor(() => {
        expect(harness.updateNodeCalls.length).toBe(1)
      })
      expect(harness.updateNodeCalls[0]).toEqual({
        canvasId,
        nodeId,
        nodeType: 'video_generation',
        prompt: 'Updated prompt only',
      })
      expect(harness.updateNodeCalls[0]?.params).toBeUndefined()

      // Verify stored node params in Yjs doc are untouched.
      const readNodeParams = () => {
        const rawNode = doc.getMap('nodes').get(nodeId) as Y.Map<unknown>
        const data = rawNode.get('data') as Y.Map<unknown>
        return data.get('params')
      }
      expect(readNodeParams()).toEqual(initialParams)

      // 2. Parameter edit must preserve untouched arrays, nested objects and null.
      const durationSelect = inspector.querySelector<HTMLSelectElement>('[data-param-key="durationSeconds"] select')
      expect(durationSelect).toBeTruthy()
      fireEvent.change(durationSelect!, { target: { value: '6' } })
      await waitFor(() => {
        expect(harness.updateNodeCalls.length).toBe(2)
      })
      expect(harness.updateNodeCalls[1]?.prompt).toBeUndefined()
      expect(harness.updateNodeCalls[1]?.params).toEqual({
        ...initialParams,
        durationSeconds: 6,
      })
      expect(readNodeParams()).toEqual({
        ...initialParams,
        durationSeconds: 6,
      })

      rendered.unmount()
    } finally {
      await harness.dispose()
    }
  })

  it('recomputes patch against confirmed node data when an earlier prompt save fails, blocking run across inspector and card until saved', async () => {
    for (const entry of ['inspector', 'card'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: `Sequential edit save failure (${entry})`,
        prompt: 'original',
        model: seedance20MiniModel.key,
        params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      })

      let failPromptWrites = true
      let releaseFirstPromptWrite: (() => void) | undefined
      let promptAtRunTime: string | undefined
      let durationAtRunTime: unknown

      const harness = await mountRegisteredSlot({
        doc,
        onUpdateNode: (req, defaultApply) => {
          if (failPromptWrites && req.prompt !== undefined) {
            if (!releaseFirstPromptWrite) {
              return new Promise(resolve => {
                releaseFirstPromptWrite = () => {
                  resolve({ ok: false, error: { message: 'HUA_CANVAS_SAVE_FAILED: prompt write failed' } })
                }
              })
            }
            return Promise.resolve({
              ok: false,
              error: { message: 'HUA_CANVAS_SAVE_FAILED: prompt write failed' },
            })
          }
          return defaultApply()
        },
        onRunNode: (_req, defaultRun) => {
          const rawNode = doc.getMap('nodes').get(nodeId) as Y.Map<unknown> | undefined
          const rawData = rawNode?.get('data') as Y.Map<unknown> | undefined
          const promptText = rawData?.get('prompt')
          promptAtRunTime = promptText instanceof Y.Text
            ? promptText.toJSON()
            : typeof promptText === 'string'
              ? promptText
              : ''
          const params = rawData?.get('params') as Record<string, unknown> | undefined
          durationAtRunTime = params?.durationSeconds
          return defaultRun()
        },
      })

      try {
        const rendered = render(
          <harness.SlotComponent
            {...harness.injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        // 1. Edit prompt from 'original' to 'replacement' and hold the first write in flight.
        const promptInput = within(inspector).getByLabelText<HTMLTextAreaElement>('prompt')
        fireEvent.change(promptInput, { target: { value: 'replacement' } })
        await waitFor(() => {
          expect(releaseFirstPromptWrite).toBeDefined()
        })

        // 2. Change duration from 5s to 6s while the prompt write is still pending, then click Run.
        const durationSelect = inspector.querySelector<HTMLSelectElement>('[data-param-key="durationSeconds"] select')
        expect(durationSelect).toBeTruthy()
        fireEvent.change(durationSelect!, { target: { value: '6' } })
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )

        // 3. Fail the first prompt write; the queued second write must recompute against confirmed data
        // and include prompt: 'replacement' alongside durationSeconds: 6, so it also fails instead of
        // letting runNode proceed with stale 'original'.
        releaseFirstPromptWrite?.()

        await waitFor(() => {
          expect(harness.updateNodeCalls.length).toBe(2)
          expect(
            entry === 'inspector'
              ? within(inspector).getByTestId('inspector-error').textContent
              : screen.getByRole('alert').textContent,
          ).toContain('failed')
        })
        expect(harness.updateNodeCalls[1]?.prompt).toBe('replacement')
        expect(harness.updateNodeCalls[1]?.params?.durationSeconds).toBe(6)
        expect(harness.runNodeSpy).toHaveBeenCalledTimes(0)

        // 4. Once prompt writes succeed again, re-save prompt and duration, then run:
        // runNode must read both 'replacement' and 6s.
        failPromptWrites = false
        fireEvent.change(promptInput, { target: { value: 'replacement' } })
        fireEvent.change(durationSelect!, { target: { value: '6' } })
        fireEvent.click(
          entry === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )

        await waitFor(() => {
          expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)
        })
        expect(promptAtRunTime).toBe('replacement')
        expect(durationAtRunTime).toBe(6)

        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })

  it('preserves externally saved params during queued prompt-only edits across inspector, card and edit-only paths', async () => {
    for (const mode of ['inspector', 'card', 'edit-only'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: `Concurrent external param update (${mode})`,
        prompt: 'initial',
        model: seedance20MiniModel.key,
        params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      })

      let releaseFirstReceipt: (() => void) | undefined
      let promptAtRunTime: string | undefined
      let durationAtRunTime: unknown

      const readNodeSnapshot = () => {
        const rawNode = doc.getMap('nodes').get(nodeId) as Y.Map<unknown> | undefined
        const rawData = rawNode?.get('data') as Y.Map<unknown> | undefined
        const promptText = rawData?.get('prompt')
        const prompt = promptText instanceof Y.Text
          ? promptText.toJSON()
          : typeof promptText === 'string'
            ? promptText
            : ''
        const params = rawData?.get('params') as Record<string, unknown> | undefined
        return { prompt, durationSeconds: params?.durationSeconds }
      }

      const harness = await mountRegisteredSlot({
        doc,
        onUpdateNode: (req, defaultApply) => {
          if (req.prompt === 'initiala' && !releaseFirstReceipt) {
            // Apply the first prompt write immediately, but hold its receipt.
            const appliedPromise = defaultApply()
            return new Promise(resolve => {
              releaseFirstReceipt = () => {
                void appliedPromise.then(resolve)
              }
            })
          }
          return defaultApply()
        },
        onRunNode: (_req, defaultRun) => {
          const snapshot = readNodeSnapshot()
          promptAtRunTime = snapshot.prompt
          durationAtRunTime = snapshot.durationSeconds
          return defaultRun()
        },
      })

      try {
        const rendered = render(
          <harness.SlotComponent
            {...harness.injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        // 1. First prompt edit is applied on Host, receipt held.
        const promptInput = within(inspector).getByLabelText<HTMLTextAreaElement>('prompt')
        fireEvent.change(promptInput, { target: { value: 'initiala' } })
        await waitFor(() => {
          expect(releaseFirstReceipt).toBeDefined()
        })

        // 2. Second prompt edit is queued while first receipt is still in flight; optionally click Run.
        fireEvent.change(promptInput, { target: { value: 'initialab' } })
        if (mode !== 'edit-only') {
          fireEvent.click(
            mode === 'inspector'
              ? within(inspector).getByTestId('node-run-button')
              : screen.getByTestId('video-card-run-button'),
          )
        }

        // 3. Another writer updates durationSeconds from 5 to 6 and delivers the delta to the mirror.
        harness.applyExternalUpdate(targetDoc => {
          const rawNode = targetDoc.getMap('nodes').get(nodeId) as Y.Map<unknown> | undefined
          const rawData = rawNode?.get('data') as Y.Map<unknown> | undefined
          const currentParams = (rawData?.get('params') as Record<string, unknown> | undefined) ?? {}
          rawData?.set('params', { ...currentParams, durationSeconds: 6 })
        })

        const durationSelect = inspector.querySelector<HTMLSelectElement>('[data-param-key="durationSeconds"] select')
        expect(durationSelect).toBeTruthy()
        await waitFor(() => {
          expect(durationSelect!.value).toBe('6')
        })

        // 4. Release the first prompt write receipt so the second prompt edit dequeues and persists.
        releaseFirstReceipt?.()

        await waitFor(() => {
          expect(harness.updateNodeCalls.length).toBe(2)
        })
        expect(harness.updateNodeCalls[0]?.prompt).toBe('initiala')
        expect(harness.updateNodeCalls[0]?.params).toBeUndefined()
        expect(harness.updateNodeCalls[1]?.prompt).toBe('initialab')
        expect(harness.updateNodeCalls[1]?.params).toBeUndefined()

        if (mode !== 'edit-only') {
          await waitFor(() => {
            expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)
          })
          expect(promptAtRunTime).toBe('initialab')
          expect(durationAtRunTime).toBe(6)
        }

        // Node re-read retains both the second prompt edit and the externally saved 6s duration.
        await waitFor(() => {
          expect(readNodeSnapshot()).toEqual({ prompt: 'initialab', durationSeconds: 6 })
        })

        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })

  it('reconciles cross-field params on switch from Seedance 2.0 to Veo 3.1/Fast and blocks manual invalid combos before runNode', async () => {
    const seedance20Model: GenerationModelOption = {
      key: ModelKeySchema.parse('video/volcengine/doubao-seedance-2-0-260128'),
      kind: 'video',
      displayName: 'Seedance 2.0',
      hasConnection: true,
      ui: {
        defaults: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
        fields: [
          {
            key: 'durationSeconds',
            label: 'Duration',
            kind: 'select',
            section: 'basic',
            defaultValue: 5,
            options: [
              { label: '5s', value: '5' },
              { label: '6s', value: '6' },
            ],
          },
          {
            key: 'ratio',
            label: 'Ratio',
            kind: 'select',
            section: 'basic',
            defaultValue: '16:9',
            options: [
              { label: '16:9', value: '16:9' },
              { label: '9:16', value: '9:16' },
            ],
          },
          {
            key: 'resolution',
            label: 'Resolution',
            kind: 'select',
            section: 'basic',
            defaultValue: '720p',
            options: [
              { label: '720p', value: '720p' },
              { label: '1080p', value: '1080p' },
            ],
          },
        ],
      },
    }

    const createVeoOption = (key: string, displayName: string): GenerationModelOption => ({
      key: ModelKeySchema.parse(key),
      kind: 'video',
      displayName,
      hasConnection: true,
      ui: {
        defaults: { aspectRatio: '16:9', resolution: '720p', durationSeconds: 8 },
        fields: [
          {
            key: 'aspectRatio',
            label: 'Aspect Ratio',
            kind: 'select',
            section: 'basic',
            defaultValue: '16:9',
            options: [
              { label: '16:9', value: '16:9' },
              { label: '9:16', value: '9:16' },
            ],
          },
          {
            key: 'resolution',
            label: 'Resolution',
            kind: 'select',
            section: 'basic',
            defaultValue: '720p',
            options: [
              { label: '720p', value: '720p' },
              { label: '1080p', value: '1080p' },
            ],
          },
          {
            key: 'durationSeconds',
            label: 'Duration',
            kind: 'integer',
            section: 'basic',
            defaultValue: 8,
            min: 4,
            max: 8,
            step: 2,
          },
        ],
      },
    })

    const veo31Model = createVeoOption('video/google/veo-3.1-generate-preview', 'Veo 3.1')
    const veo31FastModel = createVeoOption('video/google/veo-3.1-fast-generate-preview', 'Veo 3.1 Fast')
    const catalog = [seedance20Model, veo31Model, veo31FastModel]
    const catalogByKey = new Map(catalog.map(item => [item.key, item]))

    const isVeoInvalidCombo = (model: string, params: Readonly<Record<string, unknown>>): boolean => (
      (model === veo31Model.key || model === veo31FastModel.key)
      && params.resolution === '1080p'
      && params.durationSeconds !== 8
    )

    for (const targetModel of [veo31Model, veo31FastModel]) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: 'Shot',
        prompt: 'A red kite over the bay',
        model: seedance20Model.key,
        params: { resolution: '1080p', durationSeconds: 6, ratio: '16:9' },
      })

      const readNodeFromDoc = () => {
        const rawNode = doc.getMap('nodes').get(nodeId) as Y.Map<unknown> | undefined
        const rawData = rawNode?.get('data') as Y.Map<unknown> | undefined
        const model = rawData?.get('model') as string | undefined
        const params = (rawData?.get('params') as Record<string, unknown> | undefined) ?? {}
        return { model, params }
      }

      const harness = await mountRegisteredSlot({
        doc,
        onGenerationModels: () => ok(catalog),
        onReconcileParams: req => {
          const target = catalogByKey.get(req.model)
          if (!target) return ok({})
          const reconciled = reconcileModelParams(req.params, target.ui)
          if (isVeoInvalidCombo(req.model, reconciled)) {
            reconciled.durationSeconds = 8
          }
          return ok(reconciled)
        },
        onValidateParams: req => {
          const target = catalogByKey.get(req.model)
          const base = target
            ? validateModelParams(req.params, target.ui)
            : { valid: true, missingKeys: [], invalidKeys: [] }
          if (!base.valid) return ok(base)
          if (isVeoInvalidCombo(req.model, req.params)) {
            return ok({ valid: false, missingKeys: [], invalidKeys: ['durationSeconds'] })
          }
          return ok(base)
        },
      })

      try {
        const { SlotComponent, injectedProps } = harness
        const rendered = render(
          <SlotComponent
            {...injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        const modelSelect = await within(inspector).findByLabelText('model')
        expect(modelSelect.textContent).toBe(seedance20Model.displayName)

        // 1. Switch from Seedance 2.0 (1080p, 6s) to Veo 3.1 / Veo 3.1 Fast:
        // Remote reconciliation preserves 1080p and resets durationSeconds to 8.
        fireEvent.click(inspector.querySelector(`[data-model-key="${targetModel.key}"]`)!)

        await waitFor(() => {
          expect(modelSelect.textContent).toBe(targetModel.displayName)
          const saved = readNodeFromDoc()
          expect(saved.model).toBe(targetModel.key)
          expect(saved.params.resolution).toBe('1080p')
          expect(saved.params.durationSeconds).toBe(8)
        })

        // Both inspector and card can run with the reconciled 1080p + 8s params.
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        // 2. User manually changes durationSeconds back to 6 while resolution is 1080p (illegal combo).
        const durationInput = inspector.querySelector<HTMLSelectElement>('[data-param-key="durationSeconds"] select')
        expect(durationInput).toBeTruthy()
        fireEvent.change(durationInput!, { target: { value: '6' } })

        // Both inspector and card display localized invalidParams alert and block running.
        await waitFor(() => {
          expect(within(inspector).getByTestId('inspector-invalid-params').textContent).toBe('invalidParams')
          expect(screen.getByTestId('video-card-invalid-params').textContent).toBe('invalidParams')
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(true)
        })
        expect(harness.runNodeSpy).not.toHaveBeenCalled()

        // 3. Control group 1: switching resolution to 720p while keeping durationSeconds=6 is valid and runs.
        const resolutionSelect = inspector.querySelector<HTMLSelectElement>('[data-param-key="resolution"] select')
        expect(resolutionSelect).toBeTruthy()
        fireEvent.change(resolutionSelect!, { target: { value: '720p' } })

        await waitFor(() => {
          expect(within(inspector).queryByTestId('inspector-invalid-params')).toBeNull()
          expect(screen.queryByTestId('video-card-invalid-params')).toBeNull()
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        fireEvent.click(within(inspector).getByTestId('node-run-button'))
        await waitFor(() => {
          expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)
        })
        const firstRunResult = await harness.runNodeSpy.mock.results[0]?.value as { ok: true; value: { id: string } } | undefined
        expect(firstRunResult?.value.id).toBeTruthy()
        harness.pushRunUpdate({ nodeId, runId: firstRunResult!.value.id, status: 'succeeded' })
        harness.flushRunUpdates()

        // 4. Control group 2: switching back to 1080p + 8s is valid and runs from the card too.
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
        })
        fireEvent.change(resolutionSelect!, { target: { value: '1080p' } })
        fireEvent.change(durationInput!, { target: { value: '8' } })

        await waitFor(() => {
          expect(within(inspector).queryByTestId('inspector-invalid-params')).toBeNull()
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        fireEvent.click(screen.getByTestId('video-card-run-button'))
        await waitFor(() => {
          expect(harness.runNodeSpy).toHaveBeenCalledTimes(2)
        })

        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })

  it('intercepts synchronous Run clicks before async validateParams settles and shows localized invalidParams', async () => {
    const veo31Model: GenerationModelOption = {
      key: ModelKeySchema.parse('video/google/veo-3.1-generate-preview'),
      kind: 'video',
      displayName: 'Veo 3.1',
      hasConnection: true,
      ui: {
        defaults: { aspectRatio: '16:9', resolution: '720p', durationSeconds: 8 },
        fields: [
          {
            key: 'aspectRatio',
            label: 'Aspect Ratio',
            kind: 'select',
            section: 'basic',
            defaultValue: '16:9',
            options: [
              { label: '16:9', value: '16:9' },
              { label: '9:16', value: '9:16' },
            ],
          },
          {
            key: 'resolution',
            label: 'Resolution',
            kind: 'select',
            section: 'basic',
            defaultValue: '720p',
            options: [
              { label: '720p', value: '720p' },
              { label: '1080p', value: '1080p' },
            ],
          },
          {
            key: 'durationSeconds',
            label: 'Duration',
            kind: 'integer',
            section: 'basic',
            defaultValue: 8,
            min: 4,
            max: 8,
            step: 2,
          },
        ],
      },
    }

    for (const trigger of ['inspector', 'card'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: 'Shot',
        prompt: 'A red kite over the bay',
        model: veo31Model.key,
        params: { aspectRatio: '16:9', resolution: '1080p', durationSeconds: 8 },
      })

      const harness = await mountRegisteredSlot({
        doc,
        onGenerationModels: () => ok([veo31Model]),
        onValidateParams: req => new Promise(resolve => {
          setTimeout(() => {
            const invalid = req.params.resolution === '1080p' && req.params.durationSeconds !== 8
            resolve(ok(invalid
              ? { valid: false, missingKeys: [], invalidKeys: ['durationSeconds'] }
              : { valid: true, missingKeys: [], invalidKeys: [] }))
          }, 20)
        }),
      })

      try {
        const { SlotComponent, injectedProps } = harness
        const rendered = render(
          <SlotComponent
            {...injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        // Change duration to 6s (invalid at 1080p) and click Run immediately before the 20ms validateParams settles.
        const durationInput = inspector.querySelector<HTMLSelectElement>('[data-param-key="durationSeconds"] select')
        expect(durationInput).toBeTruthy()
        fireEvent.change(durationInput!, { target: { value: '6' } })
        fireEvent.click(
          trigger === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )

        await waitFor(() => {
          if (trigger === 'inspector') {
            expect(within(inspector).getByTestId('inspector-error').textContent).toBe('invalidParams')
          } else {
            expect(within(inspector).getByTestId('inspector-invalid-params').textContent).toBe('invalidParams')
          }
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(true)
        })
        expect(harness.runNodeSpy).not.toHaveBeenCalled()

        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })

  it('aborts runNode and attaches to existing running execution if running arrives during pre-submit validateParams', async () => {
    for (const trigger of ['inspector', 'card'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: 'Shot',
        prompt: 'A red kite over the bay',
        model: seedance20MiniModel.key,
        params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      })

      let holdNextValidation = false
      let releaseValidation: (() => void) | undefined
      const harness = await mountRegisteredSlot({
        doc,
        onValidateParams: () => {
          if (!holdNextValidation) {
            return ok({ valid: true, missingKeys: [], invalidKeys: [] })
          }
          holdNextValidation = false
          return new Promise(resolve => {
            releaseValidation = () => {
              resolve({ ok: true, value: { valid: true, missingKeys: [], invalidKeys: [] } })
            }
          })
        },
      })

      try {
        const { SlotComponent, injectedProps } = harness
        const rendered = render(
          <SlotComponent
            {...injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        // Hold the pre-submit validateParams call, then click Run.
        holdNextValidation = true
        fireEvent.click(
          trigger === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )

        await waitFor(() => {
          expect(releaseValidation).toBeDefined()
        })

        // Another run becomes running while validateParams is still in flight.
        harness.pushRunUpdate({ nodeId, runId: 'run-concurrent-active', status: 'running' })
        harness.flushRunUpdates()
        await new Promise(resolve => setTimeout(resolve, 0))

        // Now resolve validateParams as valid; bridgeFlows must NOT invoke runNode.
        releaseValidation!()

        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-cancel-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-cancel-button').disabled).toBe(false)
        })
        expect(harness.runNodeSpy).not.toHaveBeenCalled()

        // Cancel targets the existing concurrent run ID rather than a new submission.
        fireEvent.click(
          trigger === 'inspector'
            ? within(inspector).getByTestId('node-cancel-button')
            : screen.getByTestId('video-card-cancel-button'),
        )
        await waitFor(() => {
          expect(harness.cancelRunSpy).toHaveBeenCalledWith({ runId: 'run-concurrent-active' })
        })

        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })

  it('aborts runNode and requires unknown confirmation if unknown arrives during pre-submit validateParams', async () => {
    for (const trigger of ['inspector', 'card'] as const) {
      const canvasId = newCanvasId()
      const nodeId = newNodeId()
      const doc = createYVideoDoc(nodeId, {
        title: 'Shot',
        prompt: 'A red kite over the bay',
        model: seedance20MiniModel.key,
        params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' },
      })

      let holdNextValidation = false
      let releaseValidation: (() => void) | undefined
      const harness = await mountRegisteredSlot({
        doc,
        onValidateParams: () => {
          if (!holdNextValidation) {
            return ok({ valid: true, missingKeys: [], invalidKeys: [] })
          }
          holdNextValidation = false
          return new Promise(resolve => {
            releaseValidation = () => {
              resolve({ ok: true, value: { valid: true, missingKeys: [], invalidKeys: [] } })
            }
          })
        },
      })

      try {
        const { SlotComponent, injectedProps } = harness
        const rendered = render(
          <SlotComponent
            {...injectedProps}
            canvasId={canvasId}
            focus={{ nodeId }}
            t={translate}
          />,
        )

        const inspector = await screen.findByTestId('generation-composer')
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        // Hold the pre-submit validateParams call, then click Run.
        holdNextValidation = true
        fireEvent.click(
          trigger === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )

        await waitFor(() => {
          expect(releaseValidation).toBeDefined()
        })

        // Another run enters unknown while validateParams is still in flight.
        harness.pushRunUpdate({ nodeId, runId: 'run-concurrent-unknown', status: 'unknown' })
        harness.flushRunUpdates()
        await new Promise(resolve => setTimeout(resolve, 0))

        // Resolve validateParams as valid; bridgeFlows must block runNode and surface unknown confirmation.
        releaseValidation!()

        await waitFor(() => {
          expect(within(inspector).getByTestId('inspector-unknown-warning').textContent).toBe('unknownRetryWarning')
          expect(screen.getByTestId('video-card-unknown-warning').textContent).toBe('unknownRetryWarning')
          expect(within(inspector).getByTestId('node-confirm-unknown-button')).toBeDefined()
          expect(screen.getByTestId('video-card-confirm-unknown-button')).toBeDefined()
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(true)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(true)
        })
        expect(harness.runNodeSpy).not.toHaveBeenCalled()

        // Confirming unknown re-enables submission, which then calls runNode once.
        fireEvent.click(
          trigger === 'inspector'
            ? within(inspector).getByTestId('node-confirm-unknown-button')
            : screen.getByTestId('video-card-confirm-unknown-button'),
        )
        await waitFor(() => {
          expect(within(inspector).getByTestId<HTMLButtonElement>('node-run-button').disabled).toBe(false)
          expect(screen.getByTestId<HTMLButtonElement>('video-card-run-button').disabled).toBe(false)
        })

        fireEvent.click(
          trigger === 'inspector'
            ? within(inspector).getByTestId('node-run-button')
            : screen.getByTestId('video-card-run-button'),
        )
        await waitFor(() => {
          expect(harness.runNodeSpy).toHaveBeenCalledTimes(1)
        })

        rendered.unmount()
      } finally {
        await harness.dispose()
      }
    }
  })
})
