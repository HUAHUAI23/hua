// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CanvasMeta } from '@hua/canvas/types'
import { openTestDatabase } from '@hua/db'
import { newCanvasId, newMediaObjectId, newNodeId, newProjectId } from '@hua/ids'
import type { MediaDerive, MediaStore } from '@hua/media-store'
import * as storyAssetsPlugin from '@hua/story-assets'
import { createFakeStoryAssets, type AssetFilter, type AssetId, type AssetInput, type AssetScope, type AssetView, type StoryAssetsChange } from '@hua/story-assets'
import * as uiAssets from '../src/client/index.ts'
import { AssetLibrary } from '../src/client/AssetLibrary.tsx'
import type { LibraryActions } from '../src/client/LibraryActions.tsx'
import {
  ASSETS_PANEL_ID,
  countAssetsByType,
  createStoryAssetsQueryClient,
  en,
  filterStoryAssets,
  findDuplicateStoryAsset,
  invalidateStoryAssetsChange,
  mapAssetErrorKey,
  normalizeAssetNameKey,
  previewAssetRefKey,
  resolveCanvasAssetScope,
  StoryAssetsBoard,
  storyAssetsKeys,
  zh,
  type StoryAssetsActions,
} from '../src/client/index.ts'

afterEach(cleanup)

type AgentOrigin = Extract<AssetView['origin'], { readonly author: 'agent' }>

const AGENT_ORIGIN: AgentOrigin = {
  author: 'agent',
  sessionId: 'sess-1' as AgentOrigin['sessionId'],
  callId: 'call-1' as AgentOrigin['callId'],
}

function createTranslator(language: 'en' | 'zh' = 'en') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaAssets', { en, zh }), 'test: story assets dictionaries')
  locale.setLocale(language)
  return locale.bind('huaAssets')
}

function createFakeActions(
  canvases: readonly CanvasMeta[],
  onChanged?: (change: StoryAssetsChange) => void,
) {
  const store = createFakeStoryAssets()
  const actions: StoryAssetsActions = {
    listCanvases: vi.fn(async () => canvases),
    listAssets: vi.fn(async (scope: AssetScope, filter?: AssetFilter) => store.list(scope, filter)),
    listReservedRefs: vi.fn(async (scope: AssetScope) => store.reservedRefs(scope)),
    upsertAsset: vi.fn(async (scope: AssetScope, input: AssetInput) => store.upsert(scope, input, { author: 'person' })),
    deleteAsset: vi.fn(async (id: AssetId) => { store.delete(id) }),
    ...(onChanged ? { emitChanged: onChanged } : {}),
  }
  return { store, actions }
}

/** The `@ref` named by the hint under the asset form's name field, if the hint is shown. */
function shownRef(dialog: HTMLElement): string | undefined {
  return /(?:Use|在提示词中用) (@.+?) (?:in prompts|引用)/.exec(dialog.textContent)?.[1]
}

async function createRealHostStoryAssets() {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const hostCtx = new Context()
  onTestFinished(async () => { await hostCtx.fiber.dispose() })
  hostCtx.provide('huaDb', database)
  hostCtx.provide('mediaDerive', { imageLineage: () => undefined } as Pick<MediaDerive, 'imageLineage'> as MediaDerive)
  hostCtx.provide('mediaStore', {
    registerOwnerKind: () => () => undefined,
    ref() {},
    unref() {},
  } as Pick<MediaStore, 'registerOwnerKind' | 'ref' | 'unref'> as MediaStore)
  await hostCtx.plugin(storyAssetsPlugin)
  return hostCtx
}

it('keeps cards usable before visibility and while thumbnails are loading or unavailable', async () => {
  const queryClient = createStoryAssetsQueryClient()
  const { actions } = createFakeActions([])
  const t = createTranslator()
  const observers = new Map<Element, (visible: boolean) => void>()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly notify: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(element: Element) { observers.set(element, isIntersecting => { this.notify([{ isIntersecting }]) }) }
    disconnect() {}
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
    queryClient.clear()
  })
  const items = (['image', 'video', 'movie'] as const).map(kind => ({
    kind, id: newMediaObjectId(), title: 'Harbor.' + kind, mime: kind === 'image' ? 'image/png' : 'video/mp4',
    source: 'upload' as const, revision: 0, createdAt: 1, width: 1, height: 1, durationMs: null, projectIds: [], canvasIds: [],
  }))
  const view = render(<AssetLibrary actions={actions} queryClient={queryClient} t={t} openStory={vi.fn()}
    listMedia={async () => ({ items })}
    library={{ currentCanvas: () => undefined, reference: vi.fn(), uses: async () => [],
      add: vi.fn(), remove: vi.fn(), save: vi.fn(), view: vi.fn() }}
  />)
  for (const item of items) {
    const card = within(await view.findByTestId('hua-library-' + item.kind))
    const button = card.getByRole('button', { name: item.title })
    const image = button.querySelector('img')!
    expect(image.hasAttribute('src')).toBe(false)
    expect(button.textContent).toBe(t(item.kind))
    const checkbox = card.getByRole('checkbox')
    fireEvent.click(checkbox)
    expect(checkbox).toHaveProperty('checked', true)
    act(() => { observers.get(image)!(true) })
    expect(image.getAttribute('src')).toBe('/hua/media/' + item.id + '?v=thumb&rev=1')
    if (item.kind === 'video') {
      fireEvent.error(image)
      expect(button.textContent).toBe(t('libraryUnavailable'))
    } else {
      fireEvent.load(image)
      expect(button.textContent).toBe('')
    }
    expect(button).toHaveProperty('disabled', false)
  }
})

describe('global library canvas labels', () => {
  it.each(['en', 'zh'] as const)('distinguishes names in destinations and deletion without exposing IDs (%s)', async language => {
    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const t = createTranslator(language)
    const home = newProjectId()
    const east = newProjectId()
    const west = newProjectId()
    const workspaces = [home, east, west].map(projectId => ({
      title: projectId === home ? 'default-workspace' : 'Studio', projectId, registered: true,
    }))
    const first = newCanvasId()
    const items = [home, home, east, west].map((projectId, index) => ({
      id: index === 0 ? first : newCanvasId(), title: 'Harbor', projectId,
      createdAt: 1, updatedAt: new Date(2026, 9, 5, 12, 30, 10 + index).getTime(),
    }))
    const mediaId = newMediaObjectId()
    const uses = [first, ...items.map(item => item.id)].map(canvasId => ({
      mediaId, canvasId, canvasTitle: 'Harbor', nodeId: newNodeId(), nodeTitle: 'Shot',
    }))
    const remove = vi.fn<LibraryActions['remove']>().mockResolvedValue(true)
    const save = vi.fn<LibraryActions['save']>().mockResolvedValue(true)
    const missingSource = newCanvasId()
    const { actions } = createFakeActions(items)
    const view = render(<AssetLibrary
      actions={{ ...actions, directory: async () => ({ items, workspaces, views: [] }) }}
      queryClient={queryClient} t={t} openStory={vi.fn()}
      listMedia={async () => ({ items: [{
        id: mediaId, title: 'Pier.png', kind: 'image', mime: 'image/png', source: 'upload', revision: 0, createdAt: 1,
        width: 1, height: 1, durationMs: null, projectIds: [], canvasIds: [], sourceCanvasId: missingSource,
      }] })}
      library={{
        currentCanvas: () => first, reference: vi.fn(), uses: async () => uses, remove,
        add: vi.fn(), save, view: vi.fn(),
      }}
    />)
    fireEvent.click(await view.findByRole('button', { name: 'Pier.png' }))
    const details = within(await view.findByRole('dialog', { name: t('mediaDetails') }))
    fireEvent.click(await details.findByRole('button', { name: t('libraryDownload') }))
    await waitFor(() => { expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: mediaId }), 'Pier.png') })
    fireEvent.click(await details.findByRole('button', { name: new RegExp('^' + t('destination')) }))
    const options = await view.findAllByRole('menuitem')
    const expected = [t('defaultWorkspace'), t('defaultWorkspace'), 'Studio', 'Studio']
      .map((name, index) => 'Harbor · ' + name + ' · 2026-10-05 12:30:' + String(10 + index))
    expect(options.map(option => option.textContent)).toEqual(expected)
    fireEvent.click(view.getByRole('menuitem', { name: /Studio · .*12:30:12/u }))
    expect(details.getByText(t('sourceCanvas')).nextElementSibling?.textContent).toBe(t('noMetadata'))
    fireEvent.click(details.getByRole('button', { name: t('delete') }))
    const dialog = await view.findByRole('dialog', { name: t('removeMedia', { count: '1' }) })
    await within(dialog).findByText(t('mediaUsed'))
    for (const label of expected) expect(within(dialog).getByText(label)).toBeTruthy()
    expect(dialog.textContent).not.toContain('Shot')
    fireEvent.click(within(dialog).getByRole('button', { name: t('delete') }))
    await waitFor(() => { expect(remove).toHaveBeenCalledExactlyOnceWith([{ id: mediaId, revision: 0 }], uses) })
  })
})

it('disables confirmation when the final usage check cannot read a canvas', async () => {
  const { actions } = createFakeActions([])
  const t = createTranslator('zh')
  const fail = async (): Promise<never> => { throw new Error('HUA_CANVAS_STORAGE_FAILED') }
  const uses = vi.fn<LibraryActions['uses']>().mockResolvedValueOnce([]).mockImplementation(fail)
  const view = render(<AssetLibrary actions={actions} queryClient={createStoryAssetsQueryClient()} t={t} openStory={vi.fn()}
    listMedia={async () => ({ items: [{
      id: newMediaObjectId(), title: 'Pier.png', kind: 'image', mime: 'image/png', source: 'upload', revision: 0,
      createdAt: 1, width: 1, height: 1, durationMs: null, projectIds: [], canvasIds: [],
    }] })}
    library={{ currentCanvas: () => undefined, reference: vi.fn(), uses, remove: fail,
      add: vi.fn(), save: vi.fn(), view: vi.fn() }} />)
  fireEvent.click(await view.findByRole('button', { name: 'Pier.png' }))
  const details = within(await view.findByRole('dialog', { name: t('mediaDetails') }))
  fireEvent.click(details.getByRole('button', { name: t('delete') }))
  const dialog = within(await view.findByRole('dialog', { name: t('removeMedia', { count: '1' }) }))
  const confirm = dialog.getByRole('button', { name: t('delete') })
  await waitFor(() => { expect(confirm).toHaveProperty('disabled', false) })
  fireEvent.click(confirm)
  expect(await dialog.findByText(t('deletionBlocked'))).toBeTruthy()
  expect(confirm).toHaveProperty('disabled', true)
})

describe('global library chat references', () => {
  it.each([true, false])('opens an original before the canvas directory refreshes (canvas selected: %s)', async selected => {
    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    queryClient.setQueryData(storyAssetsKeys.scopes(), { items: [] })
    const directory = Promise.withResolvers<CanvasMeta[]>()
    const canvas = { id: newCanvasId(), title: 'Harbor', createdAt: 1, updatedAt: 1 }
    const target = selected ? canvas.id : undefined
    const reference = vi.fn<LibraryActions['reference']>().mockResolvedValue('inserted')
    const { actions } = createFakeActions([])
    const media = { id: newMediaObjectId(), title: 'Harbor.png' }
    const view = render(<AssetLibrary
      actions={{ ...actions, listCanvases: () => directory.promise }}
      queryClient={queryClient} t={createTranslator()} openStory={vi.fn()}
      listMedia={async () => ({ items: [{
        ...media, kind: 'image', mime: 'image/png', source: 'upload', revision: 0, createdAt: 1,
        width: 1, height: 1, durationMs: null, projectIds: [], canvasIds: [],
      }] })}
      library={{
        currentCanvas: () => target, reference, uses: async () => [],
        add: vi.fn(), remove: vi.fn(), save: vi.fn(), view: vi.fn(),
      }}
    />)
    fireEvent.click(await view.findByRole('button', { name: media.title }))
    const button = await view.findByRole('button', { name: 'Reference in chat' })
    if (selected) {
      expect(button.hasAttribute('disabled')).toBe(true)
      fireEvent.click(button)
      expect(reference).not.toHaveBeenCalled()
      directory.resolve([{ ...canvas, id: newCanvasId() }, canvas])
      await waitFor(() => { expect(button.hasAttribute('disabled')).toBe(false) })
    }
    fireEvent.click(button)
    expect(reference).toHaveBeenCalledExactlyOnceWith(media, target)
    if (!selected) directory.resolve([])
  })
})

describe('ref-preview and filtering helpers', () => {
  it('computes stable @ref keys matching Host rules including collision suffixes and CJK fallback', () => {
    expect(previewAssetRefKey('character', '')).toBeNull()
    expect(previewAssetRefKey('character', '   ')).toBeNull()
    expect(previewAssetRefKey('character', 'Alice Vance')).toBe('char_alice-vance')
    expect(previewAssetRefKey('scene', 'Old Harbor #2')).toBe('scene_old-harbor-2')
    expect(previewAssetRefKey('prop', 'Brass Key')).toBe('prop_brass-key')
    expect(previewAssetRefKey('character', '林晚')).toBe('char_1')
    expect(previewAssetRefKey('character', 'Alice', new Set(['char_alice']))).toBe('char_alice-2')
    expect(previewAssetRefKey('character', 'Alice', new Set(['char_alice', 'char_alice-2']))).toBe('char_alice-3')
  })

  it('filters assets by category and searches name, @ref, and description', () => {
    const scope: AssetScope = { kind: 'canvas', id: newCanvasId() }
    const store = createFakeStoryAssets()
    const alice = store.upsert(scope, { type: 'character', name: 'Alice', description: 'Red coat detective' }, { author: 'person' })
    const harbor = store.upsert(scope, { type: 'scene', name: 'Old Harbor', description: 'Foggy pier at dusk' }, AGENT_ORIGIN)
    const key = store.upsert(scope, { type: 'prop', name: 'Brass Key', description: 'Opens the lighthouse door' }, { author: 'person' })
    const all: readonly AssetView[] = [alice, harbor, key]

    expect(countAssetsByType(all)).toEqual({ character: 1, scene: 1, prop: 1 })
    expect(filterStoryAssets(all, 'all', '')).toHaveLength(3)
    expect(filterStoryAssets(all, 'scene', '')).toEqual([harbor])
    expect(filterStoryAssets(all, 'all', '@prop_brass')).toEqual([key])
    expect(filterStoryAssets(all, 'all', 'foggy')).toEqual([harbor])
    expect(filterStoryAssets(all, 'character', 'foggy')).toEqual([])
  })

  it('maps domain error codes to localized error keys', () => {
    expect(mapAssetErrorKey(Object.assign(new Error('dup'), { code: 'HUA_ASSET_CONFLICT' }))).toBe('errorConflict')
    expect(mapAssetErrorKey(new Error('RPC failed: HUA_ASSET_NOT_FOUND'))).toBe('errorNotFound')
    expect(mapAssetErrorKey(new Error('RPC failed: HUA_ASSET_INVALID_INPUT'))).toBe('errorInvalidInput')
    expect(mapAssetErrorKey(new Error('RPC failed: HUA_ASSET_STORAGE_FAILED'))).toBe('errorStorage')
    expect(mapAssetErrorKey(new Error('unexpected'))).toBe('errorGeneric')
  })

  it('detects case-insensitive and NFKC-equivalent duplicate names within the same type', () => {
    const scope: AssetScope = { kind: 'canvas', id: newCanvasId() }
    const store = createFakeStoryAssets()
    const alice = store.upsert(scope, { type: 'character', name: 'Alice', description: 'Detective' }, { author: 'person' })
    const all: readonly AssetView[] = [alice]

    expect(normalizeAssetNameKey('  Ａｌｉｃｅ ')).toBe('alice')
    expect(findDuplicateStoryAsset(all, 'character', 'alice')).toEqual(alice)
    expect(findDuplicateStoryAsset(all, 'character', ' Ａｌｉｃｅ ')).toEqual(alice)
    expect(findDuplicateStoryAsset(all, 'scene', 'alice')).toBeUndefined()
    expect(findDuplicateStoryAsset(all, 'character', 'alice', alice.id)).toBeUndefined()
  })
})

describe('AssetLibrary workspace copies', () => {
  function renderLibrary(language: 'zh' | 'en', actions: StoryAssetsActions) {
    return render(<AssetLibrary queryClient={createStoryAssetsQueryClient()} t={createTranslator(language)}
      listMedia={async () => ({ items: [] })} openStory={vi.fn()} actions={actions}
      library={{
        currentCanvas: () => undefined, reference: vi.fn(), uses: async () => [],
        add: vi.fn(), remove: vi.fn(), save: vi.fn(), view: vi.fn(),
      }}
    />)
  }

  it('distinguishes a skipped standalone story from an unreadable directory entry', async () => {
    const canvas = { id: newCanvasId(), title: '岛屿', createdAt: 1, updatedAt: 1 }
    const broken = newCanvasId()
    const { actions, store } = createFakeActions([canvas])
    store.upsert({ kind: 'canvas', id: canvas.id }, { type: 'scene', name: '灯塔' }, AGENT_ORIGIN)
    const view = renderLibrary('zh', {
      ...actions,
      libraryDirectory: async () => ({ items: [canvas], views: [], unreadableIds: [broken] }),
      libraryStories: async scope => ({ items: store.list(scope), incomplete: true }),
    })
    expect(await view.findByText('灯塔')).toBeTruthy()
    const alert = await view.findByRole('alert')
    expect(alert.textContent).toContain('有 1 张画布无法读取')
    expect(alert.textContent).toContain('部分故事资产无法读取')
    expect(alert.textContent).toContain(broken)
    expect(alert.textContent).toContain(canvas.title)
  })

  it('keeps the media filter empty state alongside an unreadable directory entry', async () => {
    const { actions } = createFakeActions([])
    const broken = newCanvasId()
    const t = createTranslator('en')
    const view = renderLibrary('en', {
      ...actions,
      libraryDirectory: async () => ({ items: [], views: [], unreadableIds: [broken] }),
    })
    expect(await view.findByText(t('libraryError'))).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: t('audio') }))
    expect((await view.findByTestId('hua-assets-empty')).textContent).toContain(t('emptyFilteredTitle'))
    expect(view.queryByText(t('libraryError'))).toBeNull()
    expect(view.getByRole('alert').textContent).toContain(broken)
  })

  it('keeps other workspaces visible and retries only through the library controls', async () => {
    const { actions, store } = createFakeActions([])
    const working = newProjectId()
    const broken = newProjectId()
    store.upsert({ kind: 'project', id: working }, { type: 'scene', name: '灯塔', description: '海边' }, { author: 'person' })
    let unavailable = true
    const view = renderLibrary('zh', {
      ...actions,
      directory: async () => ({ items: [], views: [], workspaces: [
        { projectId: working, title: '海岛', registered: true },
        { projectId: broken, title: '夜渡', registered: true },
      ] }),
      listAssets: async scope => {
        if (scope.id === broken && unavailable) throw new Error('HUA_STORAGE_FAILED')
        return store.list(scope)
      },
    })
    expect(await view.findByText('灯塔')).toBeTruthy()
    const alert = await view.findByRole('alert')
    expect(alert.textContent).toContain('夜渡')
    expect(alert.textContent).not.toContain('HUA_')
    unavailable = false
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    await waitFor(() => { expect(view.queryByRole('alert')).toBeNull() })
  })

  it('shows the shared retry state when both the directory and media database fail', async () => {
    const { actions } = createFakeActions([])
    const t = createTranslator('en')
    const offline = async (): Promise<never> => { throw new Error('HUA_STORAGE_FAILED') }
    const view = render(<AssetLibrary queryClient={createStoryAssetsQueryClient()} t={t}
      listMedia={offline} openStory={vi.fn()} actions={{ ...actions, directory: offline }}
      library={{ currentCanvas: () => undefined, reference: vi.fn(), uses: async () => [],
        add: vi.fn(), remove: vi.fn(), save: vi.fn(), view: vi.fn() }} />)
    const alert = within(await view.findByRole('alert'))
    expect(alert.getByRole('heading', { name: t('libraryError') })).toBeTruthy()
    expect(alert.getByRole('button', { name: t('retry') })).toBeTruthy()
    expect(view.container.textContent).not.toContain('HUA_')
    expect(view.queryByTestId('hua-assets-empty')).toBeNull()
  })

  it('copies from A to C after changing the default B and resolving a name conflict in C', async () => {
    const [source, current, destination] = [newProjectId(), newProjectId(), newProjectId()]
    const { store, actions } = createFakeActions([])
    const person = { author: 'person' } as const
    const original = store.upsert({ kind: 'project', id: source }, { type: 'character', name: '阿林', description: '船夫' }, person)
    const mine = store.upsert({ kind: 'project', id: current }, { type: 'character', name: '小青', description: '送信人' }, person)
    const existing = store.upsert({ kind: 'project', id: destination }, { type: 'character', name: '阿林', description: '医生' }, person)
    const view = renderLibrary('zh', {
      ...actions,
      directory: async () => ({ items: [], views: [], currentProjectId: current, workspaces: [
        { projectId: source, title: '旧片', registered: false },
        { projectId: destination, title: '海岛', registered: true },
        { projectId: current, title: '夜渡', registered: true },
      ] }),
      copyAsset: async (id, scope, name) => store.copy(id, scope, { name }, person),
    })
    const card = within(await view.findByTestId('hua-library-story-' + original.id))
    expect(card.getByRole('button', { name: /旧片/u }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(card.getByRole('button', { name: '复制到工作区…' }))
    const dialog = within(await view.findByTestId('hua-assets-copy-dialog'))
    const submit = dialog.getByRole('button', { name: '复制' })
    const changeTarget = (from: string, to: string) => {
      fireEvent.click(dialog.getByRole('button', { name: '目标工作区 ' + from }))
      expect(view.queryByRole('menuitem', { name: '旧片' })).toBeNull()
      fireEvent.click(view.getByRole('menuitem', { name: to }))
    }
    changeTarget('夜渡', '海岛')
    fireEvent.click(submit)
    expect((await dialog.findByRole('alert')).textContent).toContain('工作区「海岛」已有同类型的同名资产「阿林」')
    changeTarget('海岛', '夜渡')
    expect(dialog.queryByRole('alert')).toBeNull()
    changeTarget('夜渡', '海岛')
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: '  ' } })
    expect(submit.hasAttribute('disabled')).toBe(true)
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: ' 船夫阿林 ' } })
    fireEvent.click(submit)
    expect(await view.findByText('已将「船夫阿林」复制到工作区「海岛」。')).toBeTruthy()
    expect(view.queryByTestId('hua-assets-copy-dialog')).toBeNull()
    expect(store.list(mine.scope)).toEqual([mine])
    expect(store.list(original.scope)).toEqual([original])
    expect(store.get(existing.id).description).toBe('医生')
    expect(await view.findByText('船夫阿林')).toBeTruthy()
  })

  it.each([
    { type: 'scene', hasCurrent: true },
    { type: 'prop', hasCurrent: false },
  ] as const)('copies a $type between identically named workspaces (current workspace set: $hasCurrent)', async ({ type, hasCurrent }) => {
    const source = newProjectId()
    const destination = newProjectId()
    const { store, actions } = createFakeActions([])
    const person = { author: 'person' } as const
    const original = store.upsert({ kind: 'project', id: source }, { type, name: 'Moon', description: 'Blue' }, person)
    const view = renderLibrary('en', {
      ...actions,
      directory: async () => ({ items: [], views: [], ...(hasCurrent && { currentProjectId: source }), workspaces: [
        { projectId: source, title: 'Island', registered: true },
        { projectId: destination, title: 'Island', registered: true },
      ] }),
      copyAsset: async (id, scope, name) => store.copy(id, scope, { name }, person),
    })
    fireEvent.click(await view.findByRole('button', { name: 'Copy to workspace…' }))
    const dialog = within(await view.findByTestId('hua-assets-copy-dialog'))
    expect(dialog.getByRole('button', { name: 'Destination workspace Island (2)' })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: 'Copy' }))
    expect(await view.findByText('Copied "Moon" to "Island (2)".')).toBeTruthy()
    expect(store.list(original.scope)).toEqual([original])
    expect(store.list({ kind: 'project', id: destination })).toMatchObject([{ name: 'Moon', type }])
  })

  it('hides copy when the source is the only workspace', async () => {
    const source = newProjectId()
    const { store, actions } = createFakeActions([])
    store.upsert({ kind: 'project', id: source }, { type: 'prop', name: '船桨', description: '木制' }, { author: 'person' })
    const view = renderLibrary('zh', {
      ...actions,
      directory: async () => ({ items: [], views: [], currentProjectId: source,
        workspaces: [{ projectId: source, title: '旧片', registered: true }] }),
      copyAsset: vi.fn(),
    })
    await view.findByText('船桨')
    expect(view.queryByRole('button', { name: '复制到工作区…' })).toBeNull()
  })
})

describe('StoryAssetsBoard states and CRUD flows', () => {
  it('renders loading, error with retry, and empty state in English', async () => {
    const t = createTranslator('en')
    const scope: AssetScope = { kind: 'canvas', id: newCanvasId() }
    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })

    let resolveFirst!: (items: readonly AssetView[]) => void
    let rejectFirst!: (error: Error) => void
    const listAssets = vi.fn()
      .mockImplementationOnce(() => new Promise<readonly AssetView[]>((resolve, reject) => {
        resolveFirst = resolve
        rejectFirst = reject
      }))
      .mockResolvedValueOnce([])

    const actions: StoryAssetsActions = {
      listCanvases: vi.fn(async () => []),
      listAssets,
      upsertAsset: vi.fn(async () => { throw new Error('unused') }),
      deleteAsset: vi.fn(async () => {}),
    }

    const view = render(
      <StoryAssetsBoard actions={actions} queryClient={queryClient} scope={scope} t={t} />,
    )

    // Loading state
    expect(view.getByTestId('hua-assets-loading').textContent).toContain(en.loadingAssets)

    // Error state
    await act(async () => {
      rejectFirst(new Error('Network down'))
    })
    await waitFor(() => {
      expect(view.getByRole('alert').textContent).toContain(en.loadError)
    })

    // Retry recovers to empty state
    fireEvent.click(view.getByRole('button', { name: en.retry }))
    await waitFor(() => {
      expect(view.getByTestId('hua-assets-empty').textContent).toContain(en.emptyTitle)
    })
    expect(listAssets).toHaveBeenCalledTimes(2)
    expect(resolveFirst).toBeTypeOf('function')
  })

  it('offers the first canvas again after a failed create and selects it on success', async () => {
    const t = createTranslator('zh')
    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const canvases: CanvasMeta[] = []
    const { actions } = createFakeActions(canvases)
    const createCanvas = vi.fn(async (title: string) => {
      const canvas = { id: newCanvasId(), title, createdAt: 1, updatedAt: 1 }
      canvases.push(canvas)
      return canvas
    }).mockRejectedValueOnce(new Error('disk full'))
    const view = render(<StoryAssetsBoard actions={{ ...actions, createCanvas }} queryClient={queryClient} t={t} />)

    const button = await view.findByRole('button', { name: zh.newCanvas })
    expect(view.queryByRole('button', { name: zh.newAsset })).toBeNull()
    fireEvent.click(button)
    expect((await view.findByRole('alert')).textContent).toBe(zh.createCanvasError)
    fireEvent.click(button)
    await view.findByRole('button', { name: zh.newAsset })
    expect(view.getByLabelText(zh.scopeLabel).textContent).toBe(zh.firstCanvasTitle)
    expect(createCanvas).toHaveBeenCalledTimes(2)
  })

  it('supports filtering, searching, creating with @ref preview, editing, and soft-deleting', async () => {
    const t = createTranslator('zh')
    const canvasId = newCanvasId()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })

    const { store, actions } = createFakeActions([
      { id: canvasId, title: '第一集分镜', createdAt: 1, updatedAt: 1 },
    ])
    store.upsert(scope, { type: 'character', name: 'Alice', description: '主角侦探' }, { author: 'person' })
    store.upsert(scope, { type: 'scene', name: 'Old Harbor', description: '雾夜码头' }, AGENT_ORIGIN)

    const view = render(<StoryAssetsBoard actions={actions} queryClient={queryClient} t={t} />)

    await waitFor(() => {
      expect(view.getByTestId('hua-asset-card-char_alice')).toBeTruthy()
      expect(view.getByTestId('hua-asset-card-scene_old-harbor')).toBeTruthy()
    })

    // Filter by scene
    fireEvent.click(view.getByRole('tab', { name: /场景/ }))
    expect(view.queryByTestId('hua-asset-card-char_alice')).toBeNull()
    expect(view.getByTestId('hua-asset-card-scene_old-harbor')).toBeTruthy()

    // Search with no match -> clear filters
    const searchbox = view.getByRole('searchbox', { name: zh.searchLabel })
    fireEvent.change(searchbox, { target: { value: '不存在的关键词' } })
    expect(view.getByTestId('hua-assets-empty-filtered').textContent).toContain(zh.emptyFilteredTitle)
    fireEvent.click(view.getByRole('button', { name: zh.clearFilters }))
    expect(view.getByTestId('hua-asset-card-char_alice')).toBeTruthy()

    // Create new prop asset with live @ref preview
    fireEvent.click(view.getByRole('button', { name: zh.newAsset }))
    const createDialog = view.getByTestId('hua-assets-form-dialog')
    fireEvent.click(within(createDialog).getByRole('radio', { name: zh.typeProp }))
    fireEvent.change(within(createDialog).getByLabelText(zh.fieldName), { target: { value: 'Brass Key' } })
    const described = within(createDialog).getByLabelText(zh.fieldName).getAttribute('aria-describedby') ?? ''
    expect(document.getElementById(described)?.textContent).toBe('在提示词中用 @Brass Key 引用，改名后引用会同步更新。')
    fireEvent.change(within(createDialog).getByLabelText(zh.fieldDescription), { target: { value: '灯塔铜钥匙' } })
    fireEvent.click(within(createDialog).getByRole('button', { name: zh.create }))

    await waitFor(() => {
      expect(view.queryByTestId('hua-assets-form-dialog')).toBeNull()
      expect(view.getByTestId('hua-asset-card-prop_brass-key')).toBeTruthy()
    })

    // Edit existing asset: type locked, stable @ref preserved, clearing description sends null
    const propCard = view.getByTestId('hua-asset-card-prop_brass-key')
    fireEvent.click(within(propCard).getByRole('button', { name: zh.edit }))
    const editDialog = view.getByTestId('hua-assets-form-dialog')
    expect(within(editDialog).getByRole('radio', { name: zh.typeCharacter }).hasAttribute('disabled')).toBe(true)
    expect(shownRef(editDialog)).toBe('@Brass Key')
    fireEvent.change(within(editDialog).getByLabelText(zh.fieldName), { target: { value: 'Ancient Brass Key' } })
    fireEvent.change(within(editDialog).getByLabelText(zh.fieldDescription), { target: { value: '' } })
    fireEvent.click(within(editDialog).getByRole('button', { name: zh.save }))

    await waitFor(() => {
      expect(view.queryByTestId('hua-assets-form-dialog')).toBeNull()
      expect(view.getByTestId('hua-asset-card-prop_brass-key').textContent).toContain('Ancient Brass Key')
      expect(view.getByTestId('hua-asset-card-prop_brass-key').textContent).toContain(zh.noDescription)
    })

    // Soft-delete asset with confirmation dialog
    fireEvent.click(within(view.getByTestId('hua-asset-card-prop_brass-key')).getByRole('button', { name: zh.delete }))
    const deleteDialog = view.getByTestId('hua-assets-delete-dialog')
    expect(deleteDialog.textContent).toContain('Ancient Brass Key')
    expect(deleteDialog.textContent).toContain('@Ancient Brass Key')
    fireEvent.click(within(deleteDialog).getByRole('button', { name: zh.deleteConfirm }))

    await waitFor(() => {
      expect(view.queryByTestId('hua-assets-delete-dialog')).toBeNull()
      expect(view.queryByTestId('hua-asset-card-prop_brass-key')).toBeNull()
    })
  })

  it('invalidates cached queries when hua/story-assets/changed fires', async () => {
    const t = createTranslator('en')
    const scope: AssetScope = { kind: 'canvas', id: newCanvasId() }
    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const { store, actions } = createFakeActions([])

    const view = render(
      <StoryAssetsBoard actions={actions} queryClient={queryClient} scope={scope} t={t} />,
    )

    await waitFor(() => {
      expect(view.getByTestId('hua-assets-empty')).toBeTruthy()
    })

    // Simulate an Agent tool writing to Host store and emitting hua/story-assets/changed
    const created = store.upsert(scope, { type: 'character', name: 'Nora', description: 'Harbor pilot' }, AGENT_ORIGIN)
    await act(async () => {
      invalidateStoryAssetsChange(queryClient, { kind: 'upsert', scope, assetId: created.id })
    })

    await waitFor(() => {
      expect(view.getByTestId('hua-asset-card-char_nora')).toBeTruthy()
      expect(view.getByTestId('hua-asset-card-char_nora').textContent).toContain(en.originAgent)
    })
  })

  it('blocks duplicate creation on case/NFKC-equivalent names and guides to editing the existing SQLite record', async () => {
    const t = createTranslator('en')
    const hostCtx = await createRealHostStoryAssets()
    const scope: AssetScope = { kind: 'canvas', id: newCanvasId() }
    const alice = hostCtx.storyAssets.upsert(scope, {
      type: 'character',
      name: 'Alice',
      description: 'Red coat detective',
    }, { author: 'person' })

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const upsertSpy = vi.fn(async (s: AssetScope, input: AssetInput) => hostCtx.storyAssetsRemote.upsert(s, input))
    const actions: StoryAssetsActions = {
      listCanvases: vi.fn(async () => []),
      listAssets: vi.fn(async (s: AssetScope, filter?: AssetFilter) => hostCtx.storyAssetsRemote.list(s, filter)),
      listReservedRefs: vi.fn(async (s: AssetScope) => hostCtx.storyAssetsRemote.reservedRefs(s)),
      upsertAsset: upsertSpy,
      deleteAsset: vi.fn(async (id: AssetId) => { hostCtx.storyAssetsRemote.delete(id) }),
    }

    const view = render(<StoryAssetsBoard actions={actions} queryClient={queryClient} scope={scope} t={t} />)
    await waitFor(() => {
      expect(view.getByTestId('hua-asset-card-char_alice')).toBeTruthy()
    })

    // Attempt to create case-variant "alice" with empty description
    fireEvent.click(view.getByRole('button', { name: en.newAsset }))
    const createDialog = view.getByTestId('hua-assets-form-dialog')
    const nameInput = within(createDialog).getByLabelText(en.fieldName)
    fireEvent.change(nameInput, { target: { value: 'alice' } })

    expect(within(createDialog).getByRole('alert').textContent).toContain('@Alice')
    expect(shownRef(createDialog)).toBeUndefined()
    expect(within(createDialog).getByRole('button', { name: en.create }).hasAttribute('disabled')).toBe(true)

    // Attempt NFKC full-width equivalent "Ａｌｉｃｅ"
    fireEvent.change(nameInput, { target: { value: ' Ａｌｉｃｅ ' } })
    expect(within(createDialog).getByRole('alert').textContent).toContain('@Alice')
    expect(within(createDialog).getByRole('button', { name: en.create }).hasAttribute('disabled')).toBe(true)

    // Clicking "Edit existing asset" switches to editing Alice with her original description intact
    fireEvent.click(within(createDialog).getByRole('button', { name: en.editExistingAsset }))
    const editDialog = view.getByTestId('hua-assets-form-dialog')
    expect(within(editDialog).getByRole('heading').textContent).toBe(en.editTitle)
    expect(within(editDialog).getByLabelText<HTMLInputElement>(en.fieldName).value).toBe('Alice')
    expect(within(editDialog).getByLabelText<HTMLTextAreaElement>(en.fieldDescription).value).toBe('Red coat detective')
    expect(shownRef(editDialog)).toBe('@Alice')

    // Original SQLite record was never silently overwritten
    expect(upsertSpy).not.toHaveBeenCalled()
    expect(hostCtx.storyAssets.get(alice.id).description).toBe('Red coat detective')
  })

  it('previews tombstone-aware @ref after soft-delete and panel reopen matching SQLite save result', async () => {
    const t = createTranslator('en')
    const hostCtx = await createRealHostStoryAssets()
    const scope: AssetScope = { kind: 'canvas', id: newCanvasId() }
    hostCtx.storyAssets.upsert(scope, { type: 'character', name: 'Alice', description: 'Original' }, { author: 'person' })

    const makeActions = (): StoryAssetsActions => ({
      listCanvases: vi.fn(async () => []),
      listAssets: vi.fn(async (s: AssetScope, filter?: AssetFilter) => hostCtx.storyAssetsRemote.list(s, filter)),
      listReservedRefs: vi.fn(async (s: AssetScope) => hostCtx.storyAssetsRemote.reservedRefs(s)),
      upsertAsset: vi.fn(async (s: AssetScope, input: AssetInput) => hostCtx.storyAssetsRemote.upsert(s, input)),
      deleteAsset: vi.fn(async (id: AssetId) => { hostCtx.storyAssetsRemote.delete(id) }),
    })

    const firstClient = createStoryAssetsQueryClient()
    onTestFinished(() => { firstClient.clear() })
    const firstView = render(<StoryAssetsBoard actions={makeActions()} queryClient={firstClient} scope={scope} t={t} />)
    await waitFor(() => {
      expect(firstView.getByTestId('hua-asset-card-char_alice')).toBeTruthy()
    })

    // Soft-delete Alice via the UI
    fireEvent.click(within(firstView.getByTestId('hua-asset-card-char_alice')).getByRole('button', { name: en.delete }))
    fireEvent.click(within(firstView.getByTestId('hua-assets-delete-dialog')).getByRole('button', { name: en.deleteConfirm }))
    await waitFor(() => {
      expect(firstView.getByTestId('hua-assets-empty')).toBeTruthy()
    })

    // Unmount and remount with a fresh QueryClient to simulate reopening the panel
    firstView.unmount()
    const reopenedClient = createStoryAssetsQueryClient()
    onTestFinished(() => { reopenedClient.clear() })
    const reopenedView = render(<StoryAssetsBoard actions={makeActions()} queryClient={reopenedClient} scope={scope} t={t} />)

    await waitFor(() => {
      expect(reopenedView.getByTestId('hua-assets-empty')).toBeTruthy()
    })
    await waitFor(() => {
      expect(reopenedClient.getQueryData(['hua', 'story-assets', 'reserved-refs', scope.kind, scope.id])).toContain('char_alice')
    })

    fireEvent.click(reopenedView.getAllByRole('button', { name: en.newAsset })[0]!)
    const dialog = reopenedView.getByTestId('hua-assets-form-dialog')
    fireEvent.change(within(dialog).getByLabelText(en.fieldName), { target: { value: 'Alice' } })
    expect(shownRef(dialog)).toBe('@Alice')

    fireEvent.click(within(dialog).getByRole('button', { name: en.create }))
    await waitFor(() => {
      expect(reopenedView.queryByTestId('hua-assets-form-dialog')).toBeNull()
      expect(reopenedView.getByTestId('hua-asset-card-char_alice-2')).toBeTruthy()
    })
  })

  it('disables creation when listAssets fails so existing SQLite assets cannot be overwritten, and recovers on retry', async () => {
    const t = createTranslator('en')
    const hostCtx = await createRealHostStoryAssets()
    const scope: AssetScope = { kind: 'canvas', id: newCanvasId() }
    const alice = hostCtx.storyAssets.upsert(scope, {
      type: 'character',
      name: 'Alice',
      description: 'Original',
    }, { author: 'person' })

    const listAssets = vi.fn<StoryAssetsActions['listAssets']>()
      .mockRejectedValueOnce(new Error('listAssets unavailable'))
      .mockImplementation(async (s, filter) => hostCtx.storyAssetsRemote.list(s, filter))
    const upsertSpy = vi.fn(async (s: AssetScope, input: AssetInput) => hostCtx.storyAssetsRemote.upsert(s, input))
    const actions: StoryAssetsActions = {
      listCanvases: vi.fn(async () => []),
      listAssets,
      listReservedRefs: vi.fn(async (s: AssetScope) => hostCtx.storyAssetsRemote.reservedRefs(s)),
      upsertAsset: upsertSpy,
      deleteAsset: vi.fn(async (id: AssetId) => { hostCtx.storyAssetsRemote.delete(id) }),
    }

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const view = render(<StoryAssetsBoard actions={actions} queryClient={queryClient} scope={scope} t={t} />)

    await waitFor(() => {
      expect(view.getByTestId('hua-assets-error').textContent).toContain(en.loadError)
    })
    expect(view.getByRole('button', { name: en.newAsset }).hasAttribute('disabled')).toBe(true)

    fireEvent.click(view.getByRole('button', { name: en.retry }))
    await waitFor(() => {
      expect(view.getByTestId('hua-asset-card-char_alice')).toBeTruthy()
      expect(view.getByRole('button', { name: en.newAsset }).hasAttribute('disabled')).toBe(false)
    })
    expect(upsertSpy).not.toHaveBeenCalled()
    expect(hostCtx.storyAssets.get(alice.id).description).toBe('Original')
  })

  it('pauses creation with error and retry when listReservedRefs fails after soft-delete, then previews @Alice after recovery', async () => {
    const t = createTranslator('en')
    const hostCtx = await createRealHostStoryAssets()
    const scope: AssetScope = { kind: 'canvas', id: newCanvasId() }
    const alice = hostCtx.storyAssets.upsert(scope, { type: 'character', name: 'Alice', description: 'Original' }, { author: 'person' })
    hostCtx.storyAssets.delete(alice.id)

    const listReservedRefs = vi.fn<NonNullable<StoryAssetsActions['listReservedRefs']>>()
      .mockRejectedValueOnce(new Error('reservedRefs unavailable'))
      .mockImplementation(async (s) => hostCtx.storyAssetsRemote.reservedRefs(s))
    const actions: StoryAssetsActions = {
      listCanvases: vi.fn(async () => []),
      listAssets: vi.fn(async (s: AssetScope, filter?: AssetFilter) => hostCtx.storyAssetsRemote.list(s, filter)),
      listReservedRefs,
      upsertAsset: vi.fn(async (s: AssetScope, input: AssetInput) => hostCtx.storyAssetsRemote.upsert(s, input)),
      deleteAsset: vi.fn(async (id: AssetId) => { hostCtx.storyAssetsRemote.delete(id) }),
    }

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const view = render(<StoryAssetsBoard actions={actions} queryClient={queryClient} scope={scope} t={t} />)

    await waitFor(() => {
      expect(view.getByTestId('hua-assets-empty')).toBeTruthy()
      expect(view.getByTestId('hua-assets-reserved-refs-error').textContent).toContain(en.reservedRefsError)
    })
    const newAssetButtons = view.getAllByRole('button', { name: en.newAsset })
    expect(newAssetButtons).toHaveLength(1)
    for (const button of newAssetButtons) {
      expect(button.hasAttribute('disabled')).toBe(true)
    }

    fireEvent.click(within(view.getByTestId('hua-assets-reserved-refs-error')).getByRole('button', { name: en.retry }))
    await waitFor(() => {
      expect(view.queryByTestId('hua-assets-reserved-refs-error')).toBeNull()
      for (const button of view.getAllByRole('button', { name: en.newAsset })) {
        expect(button.hasAttribute('disabled')).toBe(false)
      }
    })

    fireEvent.click(view.getByRole('button', { name: en.newAsset }))
    const dialog = view.getByTestId('hua-assets-form-dialog')
    fireEvent.change(within(dialog).getByLabelText(en.fieldName), { target: { value: 'Alice' } })
    expect(shownRef(dialog)).toBe('@Alice')
    fireEvent.click(within(dialog).getByRole('button', { name: en.create }))

    await waitFor(() => {
      expect(view.queryByTestId('hua-assets-form-dialog')).toBeNull()
      expect(view.getByTestId('hua-asset-card-char_alice-2')).toBeTruthy()
    })
  })

  it('pauses creation and @ref preview inside an already-open create modal if scope refetch fails, and recovers on retry', async () => {
    const t = createTranslator('en')
    const hostCtx = await createRealHostStoryAssets()
    const scope: AssetScope = { kind: 'canvas', id: newCanvasId() }

    let failReservedRefs = false
    const actions: StoryAssetsActions = {
      listCanvases: vi.fn(async () => []),
      listAssets: vi.fn(async (s: AssetScope, filter?: AssetFilter) => hostCtx.storyAssetsRemote.list(s, filter)),
      listReservedRefs: vi.fn(async (s: AssetScope) => {
        if (failReservedRefs) throw new Error('reservedRefs transient failure')
        return hostCtx.storyAssetsRemote.reservedRefs(s)
      }),
      upsertAsset: vi.fn(async (s: AssetScope, input: AssetInput) => hostCtx.storyAssetsRemote.upsert(s, input)),
      deleteAsset: vi.fn(async (id: AssetId) => { hostCtx.storyAssetsRemote.delete(id) }),
    }

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const view = render(<StoryAssetsBoard actions={actions} queryClient={queryClient} scope={scope} t={t} />)

    await waitFor(() => {
      expect(view.getAllByRole('button', { name: en.newAsset })[0]!.hasAttribute('disabled')).toBe(false)
    })
    fireEvent.click(view.getAllByRole('button', { name: en.newAsset })[0]!)
    const dialog = view.getByTestId('hua-assets-form-dialog')
    fireEvent.change(within(dialog).getByLabelText(en.fieldName), { target: { value: 'Alice' } })
    expect(shownRef(dialog)).toBe('@Alice')

    // Background refetch fails while the create modal is open.
    failReservedRefs = true
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['hua', 'story-assets', 'reserved-refs', scope.kind, scope.id] })
    })
    await waitFor(() => {
      expect(within(dialog).getByTestId('hua-assets-form-scope-error').textContent).toContain(en.scopeDataError)
    })
    expect(shownRef(dialog)).toBeUndefined()
    expect(within(dialog).getByRole('button', { name: en.create }).hasAttribute('disabled')).toBe(true)

    // Retry inside the modal recovers preview and submission.
    failReservedRefs = false
    fireEvent.click(within(within(dialog).getByTestId('hua-assets-form-scope-error')).getByRole('button', { name: en.retry }))
    await waitFor(() => {
      expect(within(dialog).queryByTestId('hua-assets-form-scope-error')).toBeNull()
      expect(shownRef(dialog)).toBe('@Alice')
      expect(within(dialog).getByRole('button', { name: en.create }).hasAttribute('disabled')).toBe(false)
    })
  })

  it('rejects concurrent Agent duplicate creation via Host createOnly without overwriting Agent data', async () => {
    const t = createTranslator('en')
    const hostCtx = await createRealHostStoryAssets()
    const scope: AssetScope = { kind: 'canvas', id: newCanvasId() }
    const actions: StoryAssetsActions = {
      listCanvases: vi.fn(async () => []),
      listAssets: vi.fn(async (s: AssetScope, filter?: AssetFilter) => hostCtx.storyAssetsRemote.list(s, filter)),
      listReservedRefs: vi.fn(async (s: AssetScope) => hostCtx.storyAssetsRemote.reservedRefs(s)),
      upsertAsset: vi.fn(async (s: AssetScope, input: AssetInput) => hostCtx.storyAssetsRemote.upsert(s, input)),
      deleteAsset: vi.fn(async (id: AssetId) => { hostCtx.storyAssetsRemote.delete(id) }),
    }

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const view = render(<StoryAssetsBoard actions={actions} queryClient={queryClient} scope={scope} t={t} />)

    await waitFor(() => {
      expect(view.getAllByRole('button', { name: en.newAsset })[0]!.hasAttribute('disabled')).toBe(false)
    })
    fireEvent.click(view.getAllByRole('button', { name: en.newAsset })[0]!)
    const dialog = view.getByTestId('hua-assets-form-dialog')
    fireEvent.change(within(dialog).getByLabelText(en.fieldName), { target: { value: 'alice' } })

    // Concurrent Agent write commits before the user clicks Create.
    const agentAlice = hostCtx.storyAssets.upsert(scope, {
      type: 'character',
      name: 'Alice',
      description: 'Agent note',
    }, AGENT_ORIGIN)

    fireEvent.click(within(dialog).getByRole('button', { name: en.create }))
    await waitFor(() => {
      expect(within(dialog).getByRole('alert').textContent).toContain(en.errorConflict)
    })
    expect(hostCtx.storyAssets.get(agentAlice.id).description).toBe('Agent note')
  })

  it('shares project scope across project canvases for list, reserved refs, and invalidation while isolating standalone canvases', async () => {
    const t = createTranslator('en')
    const hostCtx = await createRealHostStoryAssets()
    const projectId = newProjectId()
    const projectScope: AssetScope = { kind: 'project', id: projectId }
    const canvasA1Id = newCanvasId()
    const canvasA2Id = newCanvasId()
    const standaloneId = newCanvasId()
    const standaloneScope: AssetScope = { kind: 'canvas', id: standaloneId }

    const canvasA1: CanvasMeta = { id: canvasA1Id, title: 'Episode 1', projectId, createdAt: 1, updatedAt: 3 }
    const canvasA2: CanvasMeta = { id: canvasA2Id, title: 'Episode 2', projectId, createdAt: 2, updatedAt: 2 }
    const standaloneCanvas: CanvasMeta = { id: standaloneId, title: 'Scratchpad', createdAt: 3, updatedAt: 1 }

    expect(resolveCanvasAssetScope(canvasA1)).toEqual(projectScope)
    expect(resolveCanvasAssetScope(canvasA2)).toEqual(projectScope)
    expect(resolveCanvasAssetScope(standaloneCanvas)).toEqual(standaloneScope)

    // Pre-populate project P with Alice and a soft-deleted tombstone OldHero, and standalone canvas with Solo.
    hostCtx.storyAssets.upsert(projectScope, { type: 'character', name: 'Alice', description: 'Project lead' }, { author: 'person' })
    const oldHero = hostCtx.storyAssets.upsert(projectScope, { type: 'character', name: 'OldHero', description: 'Retired' }, { author: 'person' })
    hostCtx.storyAssets.delete(oldHero.id)
    hostCtx.storyAssets.upsert(standaloneScope, { type: 'prop', name: 'Solo', description: 'Standalone prop' }, { author: 'person' })

    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const actions: StoryAssetsActions = {
      listCanvases: vi.fn(async () => [canvasA1, canvasA2, standaloneCanvas]),
      listAssets: vi.fn(async (s: AssetScope, filter?: AssetFilter) => hostCtx.storyAssetsRemote.list(s, filter)),
      listReservedRefs: vi.fn(async (s: AssetScope) => hostCtx.storyAssetsRemote.reservedRefs(s)),
      upsertAsset: vi.fn(async (s: AssetScope, input: AssetInput) => hostCtx.storyAssetsRemote.upsert(s, input)),
      deleteAsset: vi.fn(async (id: AssetId) => { hostCtx.storyAssetsRemote.delete(id) }),
    }

    const view = render(<StoryAssetsBoard actions={actions} queryClient={queryClient} t={t} />)

    // Canvas A1 is selected and shows project P's Alice, not standalone Solo.
    await waitFor(() => {
      expect(view.getByTestId('hua-asset-card-char_alice')).toBeTruthy()
    })
    const scopeSelect = within(view.container).getByLabelText<HTMLSelectElement>(en.scopeLabel)
    expect(scopeSelect.value).toBe(canvasA1Id)
    expect(view.queryByTestId('hua-asset-card-prop_solo')).toBeNull()

    // Creating Bob under canvas A1 writes into project P, leaving A1's standalone canvas scope empty.
    fireEvent.click(view.getByRole('button', { name: en.newAsset }))
    const createDialog = view.getByTestId('hua-assets-form-dialog')
    fireEvent.change(within(createDialog).getByLabelText(en.fieldName), { target: { value: 'Bob' } })
    fireEvent.click(within(createDialog).getByRole('button', { name: en.create }))
    await waitFor(() => {
      expect(view.queryByTestId('hua-assets-form-dialog')).toBeNull()
      expect(view.getByTestId('hua-asset-card-char_bob')).toBeTruthy()
    })
    expect(hostCtx.storyAssets.list(projectScope).map(a => a.name)).toEqual(expect.arrayContaining(['Alice', 'Bob']))
    expect(hostCtx.storyAssets.list({ kind: 'canvas', id: canvasA1Id })).toEqual([])

    // Switching to sibling project canvas A2 shares Alice, Bob, and tombstone @char_oldhero.
    fireEvent.change(scopeSelect, { target: { value: canvasA2Id } })
    expect(scopeSelect.value).toBe(canvasA2Id)
    await waitFor(() => {
      expect(view.getByTestId('hua-asset-card-char_alice')).toBeTruthy()
      expect(view.getByTestId('hua-asset-card-char_bob')).toBeTruthy()
    })
    fireEvent.click(view.getByRole('button', { name: en.newAsset }))
    const siblingDialog = view.getByTestId('hua-assets-form-dialog')
    fireEvent.change(within(siblingDialog).getByLabelText(en.fieldName), { target: { value: 'OldHero' } })
    expect(shownRef(siblingDialog)).toBe('@OldHero')
    fireEvent.click(within(siblingDialog).getByRole('button', { name: en.cancel }))

    // Project scope invalidation refreshes A2 (and switching back to A1 shows the same asset).
    const carol = hostCtx.storyAssets.upsert(projectScope, { type: 'character', name: 'Carol', description: 'Added on Host' }, AGENT_ORIGIN)
    await act(async () => {
      invalidateStoryAssetsChange(queryClient, { kind: 'upsert', scope: projectScope, assetId: carol.id })
    })
    await waitFor(() => {
      expect(view.getByTestId('hua-asset-card-char_carol')).toBeTruthy()
    })

    // Switching to standalone canvas C isolates it from project P.
    fireEvent.change(scopeSelect, { target: { value: standaloneId } })
    await waitFor(() => {
      expect(view.getByTestId('hua-asset-card-prop_solo')).toBeTruthy()
      expect(view.queryByTestId('hua-asset-card-char_alice')).toBeNull()
    })
    fireEvent.click(view.getByRole('button', { name: en.newAsset }))
    const standaloneDialog = view.getByTestId('hua-assets-form-dialog')
    fireEvent.change(within(standaloneDialog).getByLabelText(en.fieldName), { target: { value: 'Alice' } })
    expect(shownRef(standaloneDialog)).toBe('@Alice')
    fireEvent.click(within(standaloneDialog).getByRole('button', { name: en.create }))
    await waitFor(() => {
      expect(view.queryByTestId('hua-assets-form-dialog')).toBeNull()
      expect(view.getByTestId('hua-asset-card-char_alice')).toBeTruthy()
    })
    expect(hostCtx.storyAssets.list(standaloneScope).map(a => a.name)).toEqual(expect.arrayContaining(['Solo', 'Alice']))
    expect(hostCtx.storyAssets.list(projectScope)).toHaveLength(3)
  })

  it('locks the open create modal target across canvas-list reordering on connection reset', async () => {
    const t = createTranslator('en')
    const hostCtx = await createRealHostStoryAssets()
    const canvasAId = newCanvasId()
    const canvasBId = newCanvasId()
    const scopeA: AssetScope = { kind: 'canvas', id: canvasAId }
    const scopeB: AssetScope = { kind: 'canvas', id: canvasBId }
    const canvasA: CanvasMeta = { id: canvasAId, title: 'Canvas A', createdAt: 1, updatedAt: 2 }
    const canvasB: CanvasMeta = { id: canvasBId, title: 'Canvas B', createdAt: 2, updatedAt: 1 }

    // Seed A with Alice + tombstone Ghost, and B with an existing Bob.
    hostCtx.storyAssets.upsert(scopeA, { type: 'character', name: 'Alice', description: 'In A' }, { author: 'person' })
    const ghost = hostCtx.storyAssets.upsert(scopeA, { type: 'character', name: 'Ghost', description: 'Removed' }, { author: 'person' })
    hostCtx.storyAssets.delete(ghost.id)
    hostCtx.storyAssets.upsert(scopeB, { type: 'character', name: 'Bob', description: 'Existing in B' }, { author: 'person' })

    let currentCanvases: readonly CanvasMeta[] = [canvasA, canvasB]
    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const actions: StoryAssetsActions = {
      listCanvases: vi.fn(async () => currentCanvases),
      listAssets: vi.fn(async (s: AssetScope, filter?: AssetFilter) => hostCtx.storyAssetsRemote.list(s, filter)),
      listReservedRefs: vi.fn(async (s: AssetScope) => hostCtx.storyAssetsRemote.reservedRefs(s)),
      upsertAsset: vi.fn(async (s: AssetScope, input: AssetInput) => hostCtx.storyAssetsRemote.upsert(s, input)),
      deleteAsset: vi.fn(async (id: AssetId) => { hostCtx.storyAssetsRemote.delete(id) }),
    }

    const view = render(<StoryAssetsBoard actions={actions} queryClient={queryClient} t={t} />)
    await waitFor(() => {
      expect(view.getByTestId('hua-asset-card-char_alice')).toBeTruthy()
    })

    // Open create modal while default first canvas is A and type Bob.
    fireEvent.click(view.getByRole('button', { name: en.newAsset }))
    const dialog = view.getByTestId('hua-assets-form-dialog')
    const nameInput = within(dialog).getByLabelText(en.fieldName)
    fireEvent.change(nameInput, { target: { value: 'Bob' } })
    expect(shownRef(dialog)).toBe('@Bob')

    // Reorder canvas list to [B, A] and invalidate via the connection/reset path.
    currentCanvases = [canvasB, canvasA]
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: storyAssetsKeys.all })
    })
    await waitFor(() => {
      expect(within(view.container).getByLabelText<HTMLSelectElement>(en.scopeLabel).value).toBe(canvasBId)
    })

    // Validation and @ref preview in the open modal still use locked scope A, not B.
    fireEvent.change(nameInput, { target: { value: 'Ghost' } })
    expect(shownRef(dialog)).toBe('@Ghost')
    fireEvent.change(nameInput, { target: { value: 'Alice' } })
    expect(within(dialog).getByRole('alert').textContent).toContain('@Alice')

    // Submit Bob: must write to A, leaving B unchanged.
    fireEvent.change(nameInput, { target: { value: 'Bob' } })
    expect(within(dialog).queryByRole('alert')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: en.create }))

    await waitFor(() => {
      expect(view.queryByTestId('hua-assets-form-dialog')).toBeNull()
    })
    expect(hostCtx.storyAssets.list(scopeA).map(a => a.name)).toEqual(expect.arrayContaining(['Alice', 'Bob']))
    expect(hostCtx.storyAssets.list(scopeB).map(a => a.name)).toEqual(['Bob'])
  })

  it('stops submission and prompts to reselect when the locked target canvas disappears or changes project membership', async () => {
    const t = createTranslator('en')
    const hostCtx = await createRealHostStoryAssets()
    const canvasAId = newCanvasId()
    const canvasBId = newCanvasId()
    const projectId = newProjectId()
    const canvasA: CanvasMeta = { id: canvasAId, title: 'Canvas A', createdAt: 1, updatedAt: 2 }
    const canvasB: CanvasMeta = { id: canvasBId, title: 'Canvas B', createdAt: 2, updatedAt: 1 }

    let currentCanvases: readonly CanvasMeta[] = [canvasA, canvasB]
    const upsertSpy = vi.fn(async (s: AssetScope, input: AssetInput) => hostCtx.storyAssetsRemote.upsert(s, input))
    const queryClient = createStoryAssetsQueryClient()
    onTestFinished(() => { queryClient.clear() })
    const actions: StoryAssetsActions = {
      listCanvases: vi.fn(async () => currentCanvases),
      listAssets: vi.fn(async (s: AssetScope, filter?: AssetFilter) => hostCtx.storyAssetsRemote.list(s, filter)),
      listReservedRefs: vi.fn(async (s: AssetScope) => hostCtx.storyAssetsRemote.reservedRefs(s)),
      upsertAsset: upsertSpy,
      deleteAsset: vi.fn(async (id: AssetId) => { hostCtx.storyAssetsRemote.delete(id) }),
    }

    const view = render(<StoryAssetsBoard actions={actions} queryClient={queryClient} t={t} />)
    await waitFor(() => {
      expect(view.getAllByRole('button', { name: en.newAsset })[0]!.hasAttribute('disabled')).toBe(false)
    })

    // Case 1: Target canvas A changes membership into project P while modal is open.
    fireEvent.click(view.getAllByRole('button', { name: en.newAsset })[0]!)
    const changedDialog = view.getByTestId('hua-assets-form-dialog')
    fireEvent.change(within(changedDialog).getByLabelText(en.fieldName), { target: { value: 'Bob' } })

    currentCanvases = [{ ...canvasA, projectId }, canvasB]
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: storyAssetsKeys.all })
    })
    await waitFor(() => {
      expect(within(changedDialog).getByTestId('hua-assets-form-target-invalid').textContent).toContain(en.targetScopeChanged)
    })
    expect(within(changedDialog).getByRole('button', { name: en.create }).hasAttribute('disabled')).toBe(true)
    expect(shownRef(changedDialog)).toBeUndefined()

    // Dismiss via Reselect scope button.
    fireEvent.click(within(changedDialog).getByRole('button', { name: en.reselectScope }))
    expect(view.queryByTestId('hua-assets-form-dialog')).toBeNull()

    // Case 2: Re-open on canvas A (now in project P), then canvas A disappears from list.
    await waitFor(() => {
      expect(view.getAllByRole('button', { name: en.newAsset })[0]!.hasAttribute('disabled')).toBe(false)
    })
    fireEvent.click(view.getAllByRole('button', { name: en.newAsset })[0]!)
    const missingDialog = view.getByTestId('hua-assets-form-dialog')
    fireEvent.change(within(missingDialog).getByLabelText(en.fieldName), { target: { value: 'Bob' } })

    currentCanvases = [canvasB]
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: storyAssetsKeys.all })
    })
    await waitFor(() => {
      expect(within(missingDialog).getByTestId('hua-assets-form-target-invalid').textContent).toContain(en.targetScopeMissing)
    })
    expect(within(missingDialog).getByRole('button', { name: en.create }).hasAttribute('disabled')).toBe(true)
    expect(upsertSpy).not.toHaveBeenCalled()
  })
})

describe('@hua/ui-assets Cordis plugin registration', () => {
  it('registers main panel, streams independent Host SQLite writes over storyAssets.watch, and auto-refreshes', async () => {
    const hostCtx = await createRealHostStoryAssets()
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const { ctx } = runtime

    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)

    const canvasId = newCanvasId()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    hostCtx.storyAssets.upsert(scope, { type: 'scene', name: 'Moonlit Pier', description: 'Opening establishing shot' }, { author: 'person' })

    let selectedPanel: MainPanelId | null = null
    const layout = {
      selectPanel(id: MainPanelId | null) { selectedPanel = id },
    }
    ctx.provide('layout', layout as never)

    const storyAssetsRemoteService = {
      listForLibrary: async (s: AssetScope) => ({ ok: true, value: hostCtx.storyAssetsRemote.listForLibrary(s) }),
      list: vi.fn(async (s: AssetScope, filter?: { readonly type?: 'character' | 'scene' | 'prop' }) =>
        ({ ok: true as const, value: hostCtx.storyAssetsRemote.list(s, filter) })),
      reservedRefs: vi.fn(async (s: AssetScope) =>
        ({ ok: true as const, value: hostCtx.storyAssetsRemote.reservedRefs(s) })),
      upsert: vi.fn(async (s: AssetScope, input: AssetInput) =>
        ({ ok: true as const, value: hostCtx.storyAssetsRemote.upsert(s, input) })),
      delete: vi.fn(async (id: AssetView['id']) => {
        hostCtx.storyAssetsRemote.delete(id)
        return { ok: true as const, value: undefined }
      }),
      get: async (id: AssetId) => ({ ok: true, value: hostCtx.storyAssets.get(id) }),
      watch: vi.fn((signal: AbortSignal) => hostCtx.storyAssetsRemote.watch(signal)),
    }
    const listCanvases = vi.fn(async () => ({
      ok: true as const,
      value: {
        items: [{ id: canvasId, title: 'Episode 1', createdAt: 1, updatedAt: 1 }],
        views: [], unreadableIds: [],
      },
    }))
    const canvasRemoteService = { list: listCanvases, listForLibrary: listCanvases }
    const mountRemote = vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => {})
    runtime.remote.provideNamespaces({
      storyAssets: storyAssetsRemoteService,
      documents: {}, playbooks: {}, mediaReview: {},
      canvas: canvasRemoteService,
      canvasLayout: {},
      assetActions: { listMedia: async () => ({ ok: true, value: { items: [] } }) },
    })

    function MainHost({ renderSlot }: PropsRenderSlots<'main'>) {
      return <div data-testid="main-host">{renderSlot('main', {}, { entryKey: ASSETS_PANEL_ID })}</div>
    }

    await runtime.root.declare({
      main: { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
    }, MainHost)

    await runtime.mount(uiAssets)
    expect(mountRemote).toHaveBeenCalledTimes(2)

    ctx.layout.selectPanel(ASSETS_PANEL_ID)
    expect(selectedPanel).toBe(ASSETS_PANEL_ID)

    const view = runtime.renderRoot()
    await waitFor(() => {
      expect(view.getByText('Moonlit Pier')).toBeTruthy()
      expect(view.queryByText(en.newAsset)).toBeNull()
    })
    await waitFor(() => {
      expect(storyAssetsRemoteService.watch).toHaveBeenCalledTimes(1)
    })

    // Independent Host write (e.g., Agent tool on separate Host context) — NO client ctx.emit!
    await act(async () => {
      hostCtx.storyAssets.upsert(scope, {
        type: 'prop',
        name: 'Lantern',
        description: 'Warm amber glow',
      }, AGENT_ORIGIN)
    })

    await waitFor(() => {
      expect(view.getByText('Lantern')).toBeTruthy()
      expect(view.getAllByTestId(/^hua-library-story-/u)).toHaveLength(2)
    })
  })
})

it('shows the same reference action on an empty card and its detail, even when a shot uses the asset', async () => {
  const canvas = { id: newCanvasId(), title: 'Episode', createdAt: 1, updatedAt: 1 }
  const { actions, store } = createFakeActions([canvas])
  const asset = store.upsert({ kind: 'canvas', id: canvas.id }, { type: 'character', name: 'Iris' }, AGENT_ORIGIN)
  const shot = { id: newNodeId(), title: 'Shot' }
  const producer = newNodeId()
  store.setImageNode(asset.defaultVariantId, producer, 'candidate')
  const openImageNode = vi.fn(async () => ({ canvasId: canvas.id, nodeId: producer, created: false }))
  const queryClient = createStoryAssetsQueryClient()
  onTestFinished(() => { queryClient.clear() })
  const commands = { ...actions, openImageNode, getAsset: async (id: AssetId) => store.get(id) }
  const board = (prepared: boolean) => <StoryAssetsBoard actions={commands} canvasId={canvas.id}
    drawer={{ close: vi.fn(), insert: vi.fn(), assetLinks: {
      canvasId: canvas.id, target: shot.id, usage: new Map([[asset.refKey, [shot]]]),
      highlight: vi.fn(), attach: vi.fn(),
      imageProducer: (id, bindings) => prepared ? bindings?.find(item => item.variantId === id)?.nodeId : undefined,
    } }} queryClient={queryClient} t={createTranslator()} />
  const view = render(board(false))
  expect(await view.findByText(en.generateReference)).toBeTruthy()
  expect(view.queryByText(en.useReference)).toBeNull()
  view.rerender(board(true))
  fireEvent.click(await view.findByText(en.viewImageNode))
  await waitFor(() => { expect(openImageNode).toHaveBeenCalledWith({ canvasId: canvas.id, assetId: asset.id }) })
  fireEvent.click(view.getByText('Iris'))
  const detail = within(await view.findByTestId('hua-asset-detail-panel'))
  expect(await detail.findByText(en.viewImageNode)).toBeTruthy()
  expect(detail.getByRole('button', { name: en.resultPolicy + ' ' + en.candidateResult })).toBeTruthy()
  view.rerender(board(false))
  expect(await detail.findByText(en.generateReference)).toBeTruthy()
})

it('pins the drawer to the requested project canvas, including when the canvas disappears', async () => {
  const id = newCanvasId()
  const projectId = newProjectId()
  const other = { id: newCanvasId(), title: 'Other', createdAt: 1, updatedAt: 1 }
  const canvas = { id, title: 'Episode', projectId, createdAt: 2, updatedAt: 2 }
  const { actions, store } = createFakeActions([other, canvas])
  const asset = store.upsert({ kind: 'project', id: projectId }, { type: 'character', name: 'Iris' }, AGENT_ORIGIN)
  const queryClient = createStoryAssetsQueryClient()
  onTestFinished(() => { queryClient.clear() })
  store.addImage(asset.defaultVariantId, newMediaObjectId())
  const insert = vi.fn(() => true)
  const view = render(<StoryAssetsBoard actions={{ ...actions, getAsset: async assetId => store.get(assetId) }}
    canvasId={id} drawer={{ close: vi.fn(), insert }} queryClient={queryClient} t={createTranslator()} />)
  fireEvent.click(await view.findByText(en.referenceAsset))
  expect(insert).toHaveBeenCalledWith(asset)
  expect(view.queryByRole('combobox')).toBeNull()
  expect(view.queryByText(en.subtitle)).toBeNull()
  expect(view.queryByTestId('hua-assets-counts')).toBeNull()
  fireEvent.click(view.getByText('Iris'))
  expect(await view.findByTestId('hua-asset-detail-panel')).toBeTruthy()
  fireEvent.click(view.getByText(en.drawerBack))
  expect(await view.findByTestId('hua-assets-list')).toBeTruthy()
  await act(async () => { queryClient.setQueryData(storyAssetsKeys.scopes(), [other]) })
  expect(await view.findByText(en.targetScopeMissing)).toBeTruthy()
  expect(actions.listAssets).not.toHaveBeenCalledWith({ kind: 'canvas', id: other.id })
})

it.each([true, false])('offers one guide action and the other in the header with a script (%s)', async hasScript => {
  const canvas = { id: newCanvasId(), title: 'Episode', projectId: newProjectId(), createdAt: 1, updatedAt: 1 }
  const { actions, store } = createFakeActions([canvas])
  const queryClient = createStoryAssetsQueryClient()
  onTestFinished(() => { queryClient.clear() })
  const answer = Promise.withResolvers<boolean>()
  const check = vi.fn(() => answer.promise)
  const insert = vi.fn()
  const view = render(<StoryAssetsBoard actions={{ ...actions, hasScript: check, getAsset: async id => store.get(id) }}
    canvasId={canvas.id} drawer={{ close: vi.fn(), insert }} queryClient={queryClient} t={createTranslator('zh')} />)
  const primary = hasScript ? zh.extract : zh.manualCreate
  const secondary = hasScript ? zh.manualCreate : zh.extract
  const expectPaths = async (testId: string) => {
    const guide = within(await view.findByTestId(testId))
    await waitFor(() => { expect(guide.getAllByRole('button').map(button => button.textContent)).toEqual([primary]) })
    expect(view.getAllByRole('button', { name: secondary })).toHaveLength(1)
    expect(guide.queryByRole('button', { name: secondary })).toBeNull()
    expect(view.queryByRole('button', { name: zh.drawerNew })).toBeNull()
    fireEvent.click(view.getByRole('button', { name: zh.extract }))
    expect(insert).toHaveBeenLastCalledWith(zh.extractRequest)
  }
  await view.findByTestId('hua-assets-empty')
  await waitFor(() => { expect(check).toHaveBeenCalledWith(canvas) })
  expect(view.queryByRole('button', { name: zh.extract })).toBeNull()
  expect(view.queryByRole('button', { name: zh.manualCreate })).toBeNull()
  await act(async () => { answer.resolve(hasScript) })
  await expectPaths('hua-assets-empty')
  expect(view.queryByRole('searchbox')).toBeNull()
  expect(view.queryByRole('tablist')).toBeNull()
  const scope = { kind: 'project', id: canvas.projectId } as const
  store.upsert(scope, { type: 'scene', name: '渡口' }, AGENT_ORIGIN)
  await act(async () => { await queryClient.invalidateQueries({ queryKey: storyAssetsKeys.scopeLists(scope) }) })
  fireEvent.click(await view.findByRole('tab', { name: zh.typeProp }))
  expect(await view.findByText('还没有道具')).toBeTruthy()
  await expectPaths('hua-assets-empty-filtered')
  fireEvent.click(view.getByRole('button', { name: zh.manualCreate }))
  expect(within(await view.findByRole('dialog')).getByText(zh.typeProp)).toBeTruthy()
})

it('shows shared failure guidance on each registration with a reason and explains missing reasons', async () => {
  const { actions } = createFakeActions([])
  const queryClient = createStoryAssetsQueryClient()
  onTestFinished(() => { queryClient.clear() })
  const row = {
    mediaId: newMediaObjectId(), provider: 'Studio', accounts: [], tasks: [],
    cleanupAt: 1700000000000, canRetry: true, canDelete: true, deletionRefusal: null, cleanupPaused: false, remoteDeletion: false,
  }
  const view = render(<AssetLibrary actions={actions} queryClient={queryClient} t={createTranslator('zh')} openStory={vi.fn()}
    listMedia={async () => ({ items: [] })}
    library={{ currentCanvas: () => undefined, reference: vi.fn(), uses: async () => [],
      reviews: { list: async () => [
        { ...row, id: 'denied', state: 'rejected', failure: 'rejected' },
        { ...row, id: 'unknown', state: 'rejected', failure: 'unspecified' },
        { ...row, id: 'timeout', state: 'failed', failure: 'upload_timeout' },
        { ...row, id: 'cleanup', state: 'deleting', failure: 'transient', canRetry: false },
        { ...row, id: 'ready', state: 'ready', failure: null, canRetry: false },
      ], retry: vi.fn(), remove: vi.fn() },
      add: vi.fn(), remove: vi.fn(), save: vi.fn(), view: vi.fn() }}
  />)
  fireEvent.click(view.getByRole('button', { name: '备案管理' }))
  const dialog = within(await view.findByRole('dialog', { name: '备案管理' }))
  const rows = await dialog.findAllByRole('article')
  expect(rows[0]?.textContent).toContain('备案被拒，请更换图片')
  expect(rows[1]?.textContent).toContain('厂商未说明原因')
  expect(rows[2]?.textContent).toContain('备案上传超时，请减小文件后重试')
  expect(rows[3]?.textContent).toContain('清理未完成，稍后自动重试')
  expect(rows[3]?.textContent).not.toContain('厂商权限')
  expect(rows[4]?.textContent).not.toContain('厂商未说明原因')
})

it.each(['auth_failed', 'permission_denied'] as const)('offers separate deletion choices for %s', async failure => {
  const { actions } = createFakeActions([])
  const queryClient = createStoryAssetsQueryClient()
  onTestFinished(() => { queryClient.clear() })
  const remove = vi.fn(async () => {})
  const view = render(<AssetLibrary actions={actions} queryClient={queryClient} t={createTranslator('zh')} openStory={vi.fn()}
    listMedia={async () => ({ items: [] })}
    library={{ currentCanvas: () => undefined, reference: vi.fn(), uses: async () => [],
      reviews: { list: async () => [{
        id: 'copy', mediaId: newMediaObjectId(), provider: 'Studio', accounts: [], tasks: [], state: 'deleting',
        failure, deletionRefusal: failure, cleanupAt: 1, canRetry: false, canDelete: true, cleanupPaused: true, remoteDeletion: true,
      }], retry: vi.fn(), remove },
      add: vi.fn(), remove: vi.fn(), save: vi.fn(), view: vi.fn() }}
  />)
  fireEvent.click(view.getByRole('button', { name: '备案管理' }))
  const row = within(await view.findByRole('article'))
  expect(row.getByText('厂商拒绝删除')).toBeTruthy()
  expect(row.getByText(failure === 'auth_failed' ? '认证失败，请检查密钥' : '账号没有删除权限')).toBeTruthy()
  expect(row.queryByText(/稍后自动重试/)).toBeNull()
  const remote = failure === 'permission_denied'
  const label = remote ? '重试删除' : '仅清理本机记录'
  fireEvent.click(row.getByRole('button', { name: label }))
  const confirmation = within(await view.findByRole('dialog', { name: '删除备案？' }))
  expect(confirmation.getByText(remote ? /将删除/ : /厂商处的副本仍在/)).toBeTruthy()
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(confirmation.getByRole('button', { name: label }))
  await vi.waitFor(() => { expect(remove).toHaveBeenCalledExactlyOnceWith('copy', remote) })
})

it('shows account and usage, blocks removal while occupied and keeps failed deletion visible', async () => {
  const { actions } = createFakeActions([])
  const t = createTranslator('zh')
  const queryClient = createStoryAssetsQueryClient()
  onTestFinished(() => { queryClient.clear() })
  const mediaId = newMediaObjectId()
  const row = {
    id: 'record', mediaId, state: 'ready', failure: null, provider: 'Studio', accounts: [], tasks: [],
    cleanupAt: 1700000000000, canRetry: false, canDelete: true, deletionRefusal: null, cleanupPaused: true, remoteDeletion: false,
  } satisfies import('@hua/media-review/types').ReviewSummary
  const remove = vi.fn().mockRejectedValue(new Error('offline'))
  const view = render(<AssetLibrary actions={actions} queryClient={queryClient} t={t} openStory={vi.fn()}
    listMedia={async () => ({ items: [] })}
    library={{ currentCanvas: () => undefined, reference: vi.fn(),
      uses: async () => [{ mediaId, canvasId: newCanvasId(), canvasTitle: '远行', nodeId: newNodeId(), nodeTitle: '车站' }],
      reviews: { list: async () => [row, { ...row, id: 'in-use', state: 'processing', cleanupAt: null, canDelete: false }], retry: vi.fn(), remove },
      add: vi.fn(), remove: vi.fn(), save: vi.fn(), view: vi.fn() }}
  />)
  fireEvent.click(view.getByRole('button', { name: '备案管理' }))
  const dialog = within(await view.findByRole('dialog', { name: '备案管理' }))
  expect(await dialog.findAllByText(/远行 \/ 车站/)).toHaveLength(2)
  expect(dialog.getAllByText(/Studio · 连接不可用/)).toHaveLength(2)
  const buttons = dialog.getAllByRole('button', { name: '仅清理本机记录' })
  expect(buttons[1]).toHaveProperty('disabled', true)
  fireEvent.click(buttons[0]!)
  const confirmation = within(await view.findByRole('dialog', { name: '删除备案？' }))
  expect(confirmation.getByText(/厂商处的副本仍在，需要到厂商控制台删除/)).toBeTruthy()
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(confirmation.getByRole('button', { name: '仅清理本机记录' }))
  expect(await confirmation.findByText(t('registrationError'))).toBeTruthy()
  expect(remove).toHaveBeenCalledExactlyOnceWith(row.id, false)
})
