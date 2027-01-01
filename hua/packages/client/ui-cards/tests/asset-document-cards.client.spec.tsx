// @vitest-environment jsdom
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { newDocumentId } from '@hua/documents'
import { newCanvasId, newMediaObjectId, newProjectId } from '@hua/ids'
import { newAssetId } from '@hua/story-assets'
import type { CardAssetSnapshot, CardDocumentSnapshot } from '../src/types.ts'
import { apply, Card } from '../src/client/index.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

function createArgs(record: Record<string, unknown>) {
  return {
    value: (key: string) => record[key],
  }
}

function createBaseFixture(language: 'en' | 'zh' = 'en') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaCards', { en, zh }), 'test: asset and doc card dictionaries')
  locale.setLocale(language)
  let resetListener: (() => void) | undefined
  const actions = {
    getAsset: vi.fn<() => Promise<CardAssetSnapshot | null>>(async () => null),
    locateAsset: vi.fn(async () => true),
    getDocument: vi.fn<() => Promise<CardDocumentSnapshot | null>>(async () => null),
    openDocument: vi.fn(async () => true),
    openMedia: vi.fn(() => true),
    onReset: vi.fn((refresh: () => void) => {
      resetListener = refresh
      return () => { resetListener = undefined }
    }),
  }
  return {
    actions,
    t: locale.bind('huaCards'),
    triggerReset: () => { resetListener?.() },
  }
}

describe('AssetChangedCard', () => {
  it.each([
    ['en', 'character', en.assetCharacter, en.assetSaved, en.openAssetBoard],
    ['zh', 'scene', zh.assetScene, zh.assetSaved, zh.openAssetBoard],
    ['zh', 'prop', zh.assetProp, zh.assetSaved, zh.openAssetBoard],
  ] as const)('renders %s asset_upsert summary with @ref, type, thumbnail and open action', async (lang, type, typeLabel, heading, actionLabel) => {
    const { actions, t } = createBaseFixture(lang)
    const assetId = newAssetId()
    const mediaId = newMediaObjectId()
    const scope = { kind: 'project' as const, id: newProjectId() }
    actions.getAsset.mockResolvedValue({
      assetId,
      scope,
      ref: '@char_lin',
      name: 'Lin',
      type,
      media: {
        id: mediaId,
        thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
        fullUrl: `/hua/media/${mediaId}`,
      },
    })
    const props = {
      actions,
      callId: 'asset-call-1',
      toolName: 'asset_upsert',
      phase: 'result',
      block: {
        meta: {
          schema: 'hua.asset.changed.v1',
          version: 1,
          action: 'upsert',
          ref: '@char_lin',
          name: 'Lin',
          type,
        },
        args: createArgs({}),
      },
      fallback: <span>Generic result</span>,
      t,
    }
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    expect(await view.findByText('Lin')).toBeTruthy()
    expect(view.getByText(heading)).toBeTruthy()
    expect(view.getByText(typeLabel)).toBeTruthy()
    expect(view.getByText('@Lin')).toBeTruthy()

    const img = await view.findByRole('img', { name: 'Lin' })
    expect(img.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)

    fireEvent.click(view.getByRole('button', { name: lang === 'en' ? en.openViewer : zh.openViewer }))
    expect(actions.openMedia).toHaveBeenCalledWith({
      items: [{
        mediaId,
        src: `/hua/media/${mediaId}`,
        thumbSrc: `/hua/media/${mediaId}?v=thumb&rev=1`,
        kind: 'image',
        title: 'Lin',
      }],
      index: 0,
      source: 'card',
    })

    fireEvent.click(view.getByRole('button', { name: actionLabel }))
    await act(async () => {})
    expect(actions.locateAsset).toHaveBeenCalledWith({ ref: '@char_lin' })
  })

  it('renders asset_attach_image with image ref, thumbnail error fallback and retry', async () => {
    const { actions, t } = createBaseFixture('en')
    const assetId = newAssetId()
    const mediaId = newMediaObjectId()
    const scope = { kind: 'canvas' as const, id: newCanvasId() }
    actions.getAsset.mockResolvedValue({
      assetId,
      scope,
      ref: '@char_lin',
      name: 'Lin',
      type: 'character',
      media: {
        id: mediaId,
        thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
        fullUrl: `/hua/media/${mediaId}`,
      },
    })
    const props = {
      actions,
      callId: 'asset-img-1',
      toolName: 'asset_attach_image',
      phase: 'result',
      block: {
        meta: {
          schema: 'hua.asset.changed.v1',
          version: 1,
          action: 'attach_image',
          ref: '@img_lin_1',
          assetRef: '@char_lin',
          mediaId,
        },
        args: createArgs({}),
      },
      fallback: <span>Generic result</span>,
      t,
    }
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    expect(await view.findByText('Lin')).toBeTruthy()
    expect(view.getByText(en.assetImageAttached)).toBeTruthy()
    expect(view.getByText('@Lin')).toBeTruthy()
    expect(view.getByText('Image @img_lin_1')).toBeTruthy()

    const img = await view.findByRole('img', { name: 'Lin' })
    fireEvent.error(img)
    expect(view.getByText(en.thumbUnavailable)).toBeTruthy()
    expect(view.queryByText(mediaId)).toBeNull()

    fireEvent.click(view.getByRole('button', { name: en.retryThumb }))
    const retried = await view.findByRole('img', { name: 'Lin' })
    expect(retried.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)
  })

  it('shows unavailable notice for deleted assets and falls back on unknown version', async () => {
    const { actions, t } = createBaseFixture('zh')
    actions.getAsset.mockResolvedValue(null)
    actions.locateAsset.mockResolvedValue(false)
    const props = {
      actions,
      callId: 'asset-deleted',
      toolName: 'asset_upsert',
      phase: 'result',
      block: {
        meta: {
          schema: 'hua.asset.changed.v1',
          version: 1,
          action: 'upsert',
          ref: '@prop_key',
          name: '黄铜钥匙',
          type: 'prop',
        },
        args: createArgs({}),
      },
      fallback: <span>Generic result</span>,
      t,
    }
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    expect(await view.findByText(zh.assetUnavailable)).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: zh.openAssetBoard }))
    await act(async () => {})
    expect(view.getByText(zh.assetUnavailable)).toBeTruthy()
    expect(view.getByText('黄铜钥匙')).toBeTruthy()

    view.unmount()
    actions.getAsset.mockClear()
    const unknownVersion = {
      ...props,
      block: {
        ...props.block,
        meta: { ...props.block.meta, version: 2 },
      },
    }
    const fallbackView = render(<Card {...unknownVersion as ComponentProps<typeof Card>} />)
    expect(fallbackView.getByText('Generic result')).toBeTruthy()
    expect(actions.getAsset).not.toHaveBeenCalled()
  })

  it.each(['create_asset', 'update_asset', 'asset_upsert'])('checks the asset before navigating from %s', async (toolName) => {
    const { t } = createBaseFixture('en')
    const assetId = newAssetId()
    const scope = { kind: 'project' as const, id: newProjectId() }
    const snapshot: CardAssetSnapshot = {
      assetId,
      scope,
      ref: '@char_lin',
      name: 'Lin',
      type: 'character',
    }
    const getAsset = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: snapshot }) // mount
      .mockResolvedValueOnce({ ok: true, value: null }) // locate while deleted
      .mockResolvedValueOnce({ ok: false, error: { message: 'offline' } }) // locate error
      .mockResolvedValueOnce({ ok: true, value: snapshot }) // locate success
    const emit = vi.fn()
    const selectPanel = vi.fn()
    type Slot = { key: string; inject(): Pick<ComponentProps<typeof Card>, 'actions'> }
    const register = vi.fn<(slot: Slot) => void>()
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('layout', { selectPanel } as never)
    let refreshNames: (() => void) | undefined
    let name = '小林'
    Object.assign(ctx, {
      emit,
      on: (event: string, listener: () => void) => {
        if (event === 'hua/story-assets/changed') refreshNames = listener
      },
      inject: (_names: readonly string[], run: (scope: Context) => void) => { run(ctx) },
      remote: { $mount: async () => async () => {}, canvas: {}, chains: {}, cardTasks: { getAsset },
        storyAssets: { list: async () => ({ ok: true, value: [{ name, refKey: 'char_lin', type: 'character' }] }) },
       },
      effect: vi.fn(),
      slots: { inject: (_name: string, run: () => void) => { run() }, register },
    })
    await apply(ctx)
    const slot = register.mock.calls.find(([entry]) => entry.key === toolName)![0]
    const props = {
      ...slot.inject(),
      callId: 'asset-nav',
      toolName,
      phase: 'result',
      block: {
        meta: {
          schema: 'hua.asset.changed.v1',
          version: 1,
          action: 'upsert',
          ref: '@char_lin',
          name: 'Lin',
          type: 'character',
        },
        args: createArgs({}),
      },
      fallback: <span>Generic result</span>,
      t,
    }
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {})
    expect(await view.findByText('@小林')).toBeTruthy()
    name = '林姐'
    await act(async () => { refreshNames?.() })
    expect(await view.findByText('@林姐')).toBeTruthy()
    const button = view.getByRole('button', { name: en.openAssetBoard })

    await act(async () => { fireEvent.click(button) })
    expect(view.getByText(en.assetUnavailable)).toBeTruthy()
    expect(emit).not.toHaveBeenCalled()
    expect(selectPanel).not.toHaveBeenCalled()

    await act(async () => { fireEvent.click(button) })
    expect(view.getByText(en.assetUnavailable)).toBeTruthy()
    expect(emit).not.toHaveBeenCalled()

    await act(async () => { fireEvent.click(button) })
    expect(view.queryByText(en.assetUnavailable)).toBeNull()
    expect(emit).toHaveBeenCalledExactlyOnceWith('hua/assets/navigate', {
      assetId,
      scope,
      ref: '@char_lin',
    })
    expect(selectPanel).toHaveBeenCalledExactlyOnceWith('hua-assets')
  })
})

describe('DocumentChangedCard', () => {
  it('renders doc_create and doc_save summaries with title, kind, version change and basis count', async () => {
    const { actions, t } = createBaseFixture('en')
    const documentId = newDocumentId()
    const upstreamId = newDocumentId()
    const scope = { kind: 'canvas' as const, id: newCanvasId() }
    actions.getDocument.mockResolvedValue({
      documentId,
      scope,
      kind: 'storyboard',
      title: 'Episode 1 Storyboard',
      currentVersion: 3,
    })

    const createdProps = {
      actions,
      callId: 'doc-create-1',
      toolName: 'doc_create',
      phase: 'result',
      block: {
        meta: {
          schema: 'hua.document.changed.v1',
          version: 1,
          action: 'created',
          documentId,
          documentVersion: 1,
          basisRefs: [],
        },
        args: createArgs({ title: 'Episode 1 Script', kind: 'script' }),
      },
      fallback: <span>Generic result</span>,
      t,
    }
    const createdView = render(<Card {...createdProps as ComponentProps<typeof Card>} />)
    expect(createdView.getByText(en.documentCreated)).toBeTruthy()
    expect(createdView.getByText('v1')).toBeTruthy()
    expect(await createdView.findByText('Episode 1 Storyboard')).toBeTruthy()
    createdView.unmount()

    const savedProps = {
      actions,
      callId: 'doc-save-1',
      toolName: 'doc_save',
      phase: 'result',
      block: {
        meta: {
          schema: 'hua.document.changed.v1',
          version: 1,
          action: 'saved',
          documentId,
          documentVersion: 3,
          basisRefs: [{ documentId: upstreamId, version: 1 }],
        },
        args: createArgs({ expectedVersion: 2 }),
      },
      fallback: <span>Generic result</span>,
      t,
    }
    const savedView = render(<Card {...savedProps as ComponentProps<typeof Card>} />)
    expect(await savedView.findByText('Episode 1 Storyboard')).toBeTruthy()
    expect(savedView.getByText(en.documentSaved)).toBeTruthy()
    expect(savedView.getByText(en.documentStoryboard)).toBeTruthy()
    expect(savedView.getByText('v2 → v3')).toBeTruthy()
    expect(savedView.getByText(en.documentBasisOne)).toBeTruthy()

    fireEvent.click(savedView.getByRole('button', { name: en.openInEditor }))
    await act(async () => {})
    expect(actions.openDocument).toHaveBeenCalledWith(documentId, 3, undefined)
    fireEvent.click(savedView.getByText(en.inspectBasis))
    fireEvent.click(savedView.getByText(upstreamId, { exact: false }))
    await act(async () => {})
    expect(actions.openDocument).toHaveBeenLastCalledWith(upstreamId, 1, undefined)
    const sessionId = SessionId('writing-' + newDocumentId())
    savedView.rerender(<Card {...savedProps as ComponentProps<typeof Card>} sessionId={sessionId} />)
    expect(savedView.getByText(en.writingSaved)).toBeTruthy()
    actions.openDocument.mockResolvedValue(false)
    fireEvent.click(savedView.getByRole('button', { name: en.openInEditor }))
    expect(await savedView.findByText(en.writingUnavailable)).toBeTruthy()
    expect(savedView.container.textContent).not.toContain('Document')
  })

  it('shows unavailable notice for deleted documents and falls back on unknown version', async () => {
    const { actions, t } = createBaseFixture('zh')
    const documentId = newDocumentId()
    actions.getDocument.mockResolvedValue(null)
    actions.openDocument.mockResolvedValue(false)
    const props = {
      actions,
      callId: 'doc-deleted',
      toolName: 'doc_create',
      phase: 'result',
      block: {
        meta: {
          schema: 'hua.document.changed.v1',
          version: 1,
          action: 'created',
          documentId,
          documentVersion: 1,
          basisRefs: [],
        },
        args: createArgs({ title: '第一集剧本', kind: 'script' }),
      },
      fallback: <span>Generic result</span>,
      t,
    }
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    expect(await view.findByText(zh.documentUnavailable)).toBeTruthy()
    expect(view.getByText('第一集剧本')).toBeTruthy()
    expect(view.getByText(zh.documentScript)).toBeTruthy()
    expect(view.getByText('第 1 版')).toBeTruthy()

    fireEvent.click(view.getByRole('button', { name: zh.openInEditor }))
    await act(async () => {})
    expect(view.getByText(zh.documentUnavailable)).toBeTruthy()

    view.unmount()
    actions.getDocument.mockClear()
    const unknownVersion = {
      ...props,
      block: {
        ...props.block,
        meta: { ...props.block.meta, version: 2 },
      },
    }
    const fallbackView = render(<Card {...unknownVersion as ComponentProps<typeof Card>} />)
    expect(fallbackView.getByText('Generic result')).toBeTruthy()
    expect(actions.getDocument).not.toHaveBeenCalled()
  })

  it('retains the card on failed navigation and requests the recorded version on retry', async () => {
    const { t } = createBaseFixture('en')
    const documentId = newDocumentId()
    const scope = { kind: 'project' as const, id: newProjectId() }
    const snapshot: CardDocumentSnapshot = {
      documentId,
      scope,
      kind: 'text',
      title: 'Production Notes',
      currentVersion: 2,
    }
    const getDocument = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: snapshot }) // mount
    const sessionId = SessionId('main')
    const original = newCanvasId()
    const selected = newCanvasId()
    const navigate = vi.fn<(target: object) => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValue(true)
    const bail = vi.fn((event: string, target: object) => event === 'hua/canvas/selected-target' ? selected : navigate(target))
    const selectPanel = vi.fn()
    type Slot = { key: string; inject(): Pick<ComponentProps<typeof Card>, 'actions'> }
    const register = vi.fn<(slot: Slot) => void>()
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('layout', { selectPanel } as never)
    Object.assign(ctx, {
      bail,
      on: vi.fn(),
      inject: (_names: readonly string[], run: (scope: Context) => void) => { run(ctx) },
      remote: { $mount: async () => async () => {}, canvas: {}, chains: {}, cardTasks: { getDocument } },
      effect: vi.fn(),
      slots: { inject: (_name: string, run: () => void) => { run() }, register },
    })
    await apply(ctx)
    const slot = register.mock.calls.find(([entry]) => entry.key === 'doc_save')![0]
    const props = {
      ...slot.inject(),
      callId: 'doc-nav', sessionId,
      toolName: 'doc_save',
      phase: 'result',
      block: {
        meta: {
          schema: 'hua.document.changed.v1',
          version: 1,
          action: 'saved',
          documentId,
          documentVersion: 2,
          basisRefs: [],
        },
        args: createArgs({ expectedVersion: 1 }),
      },
      fallback: <span>Generic result</span>,
      t,
    }
    const view = render(<Card {...props as ComponentProps<typeof Card>} />)
    await act(async () => {})
    const button = view.getByRole('button', { name: en.openInEditor })

    await act(async () => { fireEvent.click(button) })
    expect(view.getByText(en.documentUnavailable)).toBeTruthy()
    expect(selectPanel).not.toHaveBeenCalled()

    await act(async () => { fireEvent.click(button) })
    expect(view.queryByText(en.documentUnavailable)).toBeNull()
    expect(bail).toHaveBeenLastCalledWith('hua/documents/navigate', { documentId, version: 2, sessionId })
    await props.actions.openDocument(documentId, 2, { sessionId, canvasId: original })
    expect(bail).toHaveBeenLastCalledWith('hua/documents/navigate', { documentId, version: 2, sessionId, canvasId: original })
    expect(bail).toHaveBeenCalledTimes(3)
    expect(selectPanel).not.toHaveBeenCalled()
  })
})

it('opens only the recorded playbook handoff version on click and retains it if unavailable', async () => {
  const { actions, t } = createBaseFixture('zh')
  const documentId = newDocumentId()
  const props = {
    actions, callId: 'handoff', toolName: 'playbook_handoff', phase: 'result', t,
    block: { meta: {
      schema: 'hua.playbook.v1', version: 1, tool: 'playbook_handoff', status: 'handoff', scriptId: newCanvasId(),
      position: { stageId: 'all', stepId: 'delivery', episode: null }, document: { documentId, version: 3 },
    } },
    fallback: <span>Generic result</span>,
  }
  actions.openDocument.mockResolvedValue(false)
  const view = render(<Card {...props as ComponentProps<typeof Card>} />)
  expect(view.getByText('第 3 版 · ' + documentId)).toBeTruthy()
  expect(view.queryByRole('button', { name: zh.plyOpen })).toBeNull()
  expect(actions.getDocument).not.toHaveBeenCalled()
  expect(actions.openDocument).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: zh.openInEditor }))
  expect(await view.findByText(zh.writingUnavailable)).toBeTruthy()
  expect(actions.openDocument).toHaveBeenCalledWith(documentId, 3, { scriptId: props.block.meta.scriptId })
  expect(view.getByText('第 3 版 · ' + documentId)).toBeTruthy()
})
