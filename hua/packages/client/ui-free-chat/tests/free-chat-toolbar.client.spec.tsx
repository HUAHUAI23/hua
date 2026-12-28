// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { FreeChatBinding } from '@hua/free-chat/types'
import type { Collection, CollectionId, EntryId } from '@hua/knowledge/types'
import type { PromptPreset, PromptPresetId } from '@hua/prompt-presets/types'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FreeChatToolbar,
  HUA_FREE_CHAT_TOOLBAR_SLOT_ID,
  apply,
  en,
  formatMessage,
  resolveToolbarDensity,
  zh,
  type FreeChatToolbarActions,
  type FreeChatTranslator,
} from '../src/client/index.ts'

afterEach(() => {
  cleanup()
})

const sid = (value: string): SessionId => brandString<SessionId>(value)
const cid = (value: string): CollectionId => brandString<CollectionId>(value)
const eid = (value: string): EntryId => brandString<EntryId>(value)
const pid = (value: string): PromptPresetId => brandString<PromptPresetId>(value)

const sampleCollections: readonly Collection[] = [
  { id: cid('01950000-0000-7000-8000-000000000001'), name: '世界观设定' },
  { id: cid('01950000-0000-7000-8000-000000000002'), name: '人物资料库' },
]

const samplePresets: readonly PromptPreset[] = [
  {
    id: pid('builtin:synopsis'),
    name: '故事梗概',
    category: '故事',
    template: '围绕“{{主题}}”写一段故事梗概。',
    builtin: true,
    variables: ['主题'],
  },
  {
    id: pid('01950000-0000-7000-8000-000000000101'),
    name: '快节奏剪辑指令',
    category: '剪辑',
    template: '请用简洁的分点列出镜头节奏与转场建议。',
    builtin: false,
    variables: [],
  },
]

const translateZh: FreeChatTranslator = (key, params) => formatMessage(zh[key], params)
const translateEn: FreeChatTranslator = (key, params) => formatMessage(en[key], params)

function createActions(overrides: Partial<FreeChatToolbarActions> = {}): FreeChatToolbarActions {
  let binding: FreeChatBinding = { collectionId: null, preset: null }
  return {
    getBinding: vi.fn<FreeChatToolbarActions['getBinding']>(async () => binding),
    setCollection: vi.fn<FreeChatToolbarActions['setCollection']>(async (_sessionId, collectionId) => {
      binding = { ...binding, collectionId }
      return binding
    }),
    setPreset: vi.fn<FreeChatToolbarActions['setPreset']>(async (_sessionId, selection) => {
      binding = {
        ...binding,
        preset: selection ? { id: selection.id, text: `rendered:${selection.id}` } : null,
      }
      return binding
    }),
    listCollections: vi.fn<FreeChatToolbarActions['listCollections']>(async () => sampleCollections),
    createCollection: vi.fn<FreeChatToolbarActions['createCollection']>(async name => ({
      id: cid('01950000-0000-7000-8000-000000000099'),
      name,
    })),
    importEntry: vi.fn<FreeChatToolbarActions['importEntry']>(async () => ({
      entryId: eid('01950000-0000-7000-8000-000000000201'),
      status: 'created' as const,
    })),
    listPresets: vi.fn<FreeChatToolbarActions['listPresets']>(async () => samplePresets),
    createPreset: vi.fn<FreeChatToolbarActions['createPreset']>(async input => ({
      id: pid('01950000-0000-7000-8000-000000000199'),
      ...input,
      builtin: false,
      variables: [],
    })),
    updatePreset: vi.fn<FreeChatToolbarActions['updatePreset']>(async (id, patch) => {
      const current = samplePresets.find(item => item.id === id) ?? samplePresets[1]!
      return {
        ...current,
        name: patch.name ?? current.name,
        category: patch.category ?? current.category,
        template: patch.template ?? current.template,
      }
    }),
    deletePreset: vi.fn<FreeChatToolbarActions['deletePreset']>(async () => {}),
    ...overrides,
  }
}

describe('FreeChatToolbar', () => {
  it('renders loading, error with retry, and empty states for knowledge picker', async () => {
    let resolveList!: (items: readonly Collection[]) => void
    const listCollections = vi.fn()
      .mockImplementationOnce(() => new Promise<readonly Collection[]>(resolve => { resolveList = resolve }))
      .mockRejectedValueOnce(new Error('sqlite busy'))
      .mockResolvedValueOnce([])

    const actions = createActions({ listCollections })
    render(<FreeChatToolbar sessionId={sid('s-1')} actions={actions} t={translateEn} />)

    fireEvent.click(screen.getByRole('button', { name: en.knowledgeButtonAria }))
    expect(screen.getByRole('status').textContent).toContain(en.knowledgeLoading)

    resolveList([])
    expect(await screen.findByText(en.knowledgeEmptyTitle)).toBeTruthy()

    // Trigger retry through a fresh mount that errors first
    cleanup()
    const errorActions = createActions({
      listCollections: vi.fn()
        .mockRejectedValueOnce(new Error('host offline'))
        .mockResolvedValueOnce(sampleCollections),
    })
    render(<FreeChatToolbar sessionId={sid('s-2')} actions={errorActions} t={translateEn} />)
    fireEvent.click(screen.getByRole('button', { name: en.knowledgeButtonAria }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('host offline')

    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(await screen.findByText('世界观设定')).toBeTruthy()
  })

  it('binds/unbinds knowledge collections, creates a collection, and quick-imports text', async () => {
    const actions = createActions()
    render(<FreeChatToolbar sessionId={sid('s-kb')} actions={actions} t={translateZh} />)

    fireEvent.click(screen.getByRole('button', { name: zh.knowledgeButtonAria }))
    const option = await screen.findByRole('option', { name: '世界观设定' })
    fireEvent.click(option)

    await waitFor(() => {
      expect(actions.setCollection).toHaveBeenCalledWith(sid('s-kb'), sampleCollections[0]!.id)
    })
    expect(screen.getByRole('button', { name: formatMessage(zh.knowledgeActiveAria, { name: '世界观设定' }) })).toBeTruthy()

    // Reopen and create a new collection
    fireEvent.click(screen.getByRole('button', { name: formatMessage(zh.knowledgeActiveAria, { name: '世界观设定' }) }))
    fireEvent.click(screen.getByRole('button', { name: `+ ${zh.knowledgeCreateToggle}` }))
    fireEvent.change(screen.getByPlaceholderText(zh.knowledgeCreatePlaceholder), { target: { value: '道具清单' } })
    fireEvent.click(screen.getByRole('button', { name: zh.knowledgeCreateSubmit }))

    expect(await screen.findByRole('option', { name: '道具清单' })).toBeTruthy()

    // Switch to quick import view and import a Markdown note
    fireEvent.click(screen.getByRole('button', { name: zh.knowledgeImportToggle }))
    fireEvent.change(screen.getByLabelText(zh.knowledgeImportNameLabel), { target: { value: '第一章设定' } })
    fireEvent.change(screen.getByLabelText(zh.knowledgeImportBodyLabel), { target: { value: '主角是一名独立导演。' } })
    fireEvent.click(screen.getByRole('button', { name: zh.knowledgeImportSubmit }))

    expect(await screen.findByText(zh.knowledgeImportCreated)).toBeTruthy()
    expect(actions.importEntry).toHaveBeenCalledWith({
      collectionId: cid('01950000-0000-7000-8000-000000000099'),
      kind: 'text',
      name: '第一章设定',
      text: '主角是一名独立导演。',
    })

    // Return to list and unbind
    fireEvent.click(screen.getByRole('button', { name: zh.knowledgeImportBack }))
    fireEvent.click(screen.getByRole('option', { name: new RegExp(zh.knowledgeNoneOption) }))
    await waitFor(() => {
      expect(actions.setCollection).toHaveBeenCalledWith(sid('s-kb'), null)
    })
  })

  it('applies variable-free preset in one click and prompts for variables on parameterized presets', async () => {
    const actions = createActions()
    render(<FreeChatToolbar sessionId={sid('s-preset')} actions={actions} t={translateZh} />)

    // One-click apply for 0-variable preset
    fireEvent.click(screen.getByRole('button', { name: zh.presetButtonAria }))
    const oneClickOption = await screen.findByRole('option', { name: /快节奏剪辑指令/ })
    fireEvent.click(oneClickOption)

    await waitFor(() => {
      expect(actions.setPreset).toHaveBeenCalledWith(sid('s-preset'), {
        id: samplePresets[1]!.id,
        values: {},
      })
    })
    expect(screen.getByRole('button', { name: formatMessage(zh.presetActiveAria, { name: '快节奏剪辑指令' }) })).toBeTruthy()

    // Parameterized preset opens variable fill-in view
    fireEvent.click(screen.getByRole('button', { name: formatMessage(zh.presetActiveAria, { name: '快节奏剪辑指令' }) }))
    const option = screen.getByRole('option', { name: /故事梗概/ })
    expect(option.textContent).toContain('需填 1 项')
    expect(option.textContent).toContain('围绕“主题”')
    expect(option.textContent).not.toContain('内置')
    fireEvent.click(option)
    expect(screen.getByRole('dialog').textContent).not.toContain('{{主题}}')

    const themeInput = await screen.findByLabelText('主题')
    fireEvent.change(themeInput, { target: { value: '星际迷航' } })
    fireEvent.click(screen.getByRole('button', { name: zh.presetVariablesApply }))

    await waitFor(() => {
      expect(actions.setPreset).toHaveBeenCalledWith(sid('s-preset'), {
        id: samplePresets[0]!.id,
        values: { 主题: '星际迷航' },
      })
    })
  })

  it('manages custom presets (create, duplicate built-in, edit, delete) in PresetManagerModal', async () => {
    const actions = createActions()
    render(<FreeChatToolbar sessionId={sid('s-mgr')} actions={actions} t={translateZh} />)

    fireEvent.click(screen.getByRole('button', { name: zh.presetButtonAria }))
    await screen.findByRole('option', { name: /故事梗概/ })
    fireEvent.click(screen.getByRole('button', { name: zh.presetManageAction }))

    const dialog = await screen.findByRole('dialog', { name: zh.managerTitle })
    expect(within(dialog).getByText('故事梗概')).toBeTruthy()
    expect(within(dialog).getByText('快节奏剪辑指令')).toBeTruthy()
    // The section heading already says built-in, so its cards do not repeat it.
    const builtins = within(dialog).getByRole('region', { name: zh.managerBuiltinSection })
    expect(within(builtins).queryByText(zh.presetBuiltinBadge)).toBeNull()
    expect(within(builtins).getByText(translateZh('presetVariablesCount', { count: 1 }))).toBeTruthy()

    // Duplicate built-in preset and save
    fireEvent.click(within(dialog).getByRole('button', { name: zh.managerDuplicateAction }))
    const createForm = screen.getByRole('dialog', { name: zh.managerFormCreateTitle })
    const nameInput = within(createForm).getByLabelText<HTMLInputElement>(zh.managerNameLabel)
    expect(nameInput.value).toBe(`故事梗概${zh.managerDuplicateSuffix}`)
    // A blank category is reported under its field, which receives focus.
    const categoryInput = within(createForm).getByLabelText(zh.managerCategoryLabel)
    fireEvent.change(categoryInput, { target: { value: ' ' } })
    fireEvent.click(within(createForm).getByRole('button', { name: zh.managerSave }))
    expect(within(createForm).getByRole('alert').textContent).toBe(zh.validationPresetCategory)
    expect(document.activeElement).toBe(categoryInput)
    fireEvent.change(categoryInput, { target: { value: '故事' } })
    fireEvent.click(within(createForm).getByRole('button', { name: zh.managerSave }))

    await waitFor(() => {
      expect(actions.createPreset).toHaveBeenCalledWith({
        name: `故事梗概${zh.managerDuplicateSuffix}`,
        category: '故事',
        template: samplePresets[0]!.template,
      })
    })

    await waitFor(() => { expect(screen.queryByRole('dialog', { name: zh.managerFormCreateTitle })).toBeNull() })

    // Edit existing custom preset
    const editButtons = within(dialog).getAllByRole('button', { name: zh.managerEditAction })
    fireEvent.click(editButtons[0]!)
    const editForm = screen.getByRole('dialog', { name: zh.managerFormEditTitle })
    fireEvent.change(within(editForm).getByLabelText(zh.managerNameLabel), { target: { value: '精修剪辑指令' } })
    fireEvent.click(within(editForm).getByRole('button', { name: zh.managerSave }))

    await waitFor(() => {
      expect(actions.updatePreset).toHaveBeenCalledWith(samplePresets[1]!.id, {
        name: '精修剪辑指令',
        category: '剪辑',
        template: samplePresets[1]!.template,
      })
    })

    // Delete custom preset with confirmation
    const deleteButtons = within(dialog).getAllByRole('button', { name: zh.managerDeleteAction })
    fireEvent.click(deleteButtons[0]!)
    const confirmation = screen.getByRole('dialog', { name: zh.managerDeleteTitle })
    expect(confirmation.textContent).toContain('精修剪辑指令')
    fireEvent.click(within(confirmation).getByRole('button', { name: zh.managerDeleteConfirm }))

    await waitFor(() => {
      expect(actions.deletePreset).toHaveBeenCalledWith(samplePresets[1]!.id)
    })
  })

  it('reloads session binding when sessionId changes', async () => {
    const actions = createActions({
      getBinding: vi.fn(async sessionId => (
        sessionId === sid('s-b')
          ? { collectionId: sampleCollections[1]!.id, preset: null }
          : { collectionId: null, preset: null }
      )),
    })

    const { rerender } = render(<FreeChatToolbar sessionId={sid('s-a')} actions={actions} t={translateZh} />)
    await waitFor(() => {
      expect(actions.getBinding).toHaveBeenCalledWith(sid('s-a'))
    })

    rerender(<FreeChatToolbar sessionId={sid('s-b')} actions={actions} t={translateZh} />)
    expect(await screen.findByRole('button', { name: formatMessage(zh.knowledgeActiveAria, { name: '人物资料库' }) })).toBeTruthy()
  })
})

describe('ui-free-chat plugin apply', () => {
  it('mounts remotes, registers locales and conversation.input.left slot, and disposes cleanly', async () => {
    const ctx = new Context()
    const disposeFreeChat = vi.fn(async () => {})
    const disposeKnowledge = vi.fn(async () => {})
    const disposePresets = vi.fn(async () => {})
    const mountResults = [disposeFreeChat, disposeKnowledge, disposePresets]
    const $mount = vi.fn(async () => mountResults.shift()!)

    const registerLocale = vi.fn(() => () => {})
    const bindLocale = vi.fn(() => (key: string) => key)
    const registerSlot = vi.fn(() => () => {})
    const injectSlot = vi.fn((_name: string, fn: () => unknown) => fn())

    const fakeRemote = {
      $mount,
      freeChat: {
        getBinding: vi.fn(async () => ({ ok: true as const, value: { collectionId: null, preset: null } })),
        setCollection: vi.fn(async () => ({ ok: true as const, value: { collectionId: null, preset: null } })),
        setPreset: vi.fn(async () => ({ ok: true as const, value: { collectionId: null, preset: null } })),
      },
      knowledge: {
        listCollections: vi.fn(async () => ({ ok: true as const, value: [] })),
        createCollection: vi.fn(async () => ({ ok: true as const, value: sampleCollections[0]! })),
        importEntry: vi.fn(async () => ({ ok: true as const, value: { entryId: eid('e1'), status: 'created' } })),
      },
      promptPresets: {
        list: vi.fn(async () => ({ ok: true as const, value: [] })),
        create: vi.fn(async () => ({ ok: true as const, value: samplePresets[1]! })),
        update: vi.fn(async () => ({ ok: true as const, value: samplePresets[1]! })),
        delete: vi.fn(async () => ({ ok: true as const, value: undefined })),
      },
    }

    for (const key of ['remote', 'remote.freeChat', 'remote.knowledge', 'remote.promptPresets', 'locale', 'slots']) {
      ctx.provide(key)
    }
    ctx.set('remote', fakeRemote as never)
    ctx.set('remote.freeChat', fakeRemote.freeChat as never)
    ctx.set('remote.knowledge', fakeRemote.knowledge as never)
    ctx.set('remote.promptPresets', fakeRemote.promptPresets as never)
    ctx.set('locale', { register: registerLocale, bind: bindLocale } as never)
    ctx.set('slots', { inject: injectSlot, register: registerSlot } as never)

    const cleanupPlugin = await apply(ctx)

    expect($mount).toHaveBeenCalledTimes(3)
    expect(registerLocale).toHaveBeenCalledWith('hua.freeChat', { en, zh })
    expect(injectSlot).toHaveBeenCalledWith('conversation.input.left', expect.any(Function))
    expect(registerSlot).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'conversation.input.left',
        id: HUA_FREE_CHAT_TOOLBAR_SLOT_ID,
      }),
      FreeChatToolbar,
    )

    await cleanupPlugin()
    expect(disposeFreeChat).toHaveBeenCalledTimes(1)
    expect(disposeKnowledge).toHaveBeenCalledTimes(1)
    expect(disposePresets).toHaveBeenCalledTimes(1)
    await ctx.fiber.dispose()
  })
})

describe('FreeChatToolbar responsive collapse', () => {
  it('resolves full, icon-only, and more density from composer width and budget', () => {
    expect(resolveToolbarDensity(0, 0, 0)).toBe('full')
    expect(resolveToolbarDensity(600, 300, 168)).toBe('full')
    expect(resolveToolbarDensity(600, 120, 168)).toBe('icon')
    expect(resolveToolbarDensity(288, 96, 168)).toBe('icon')
    expect(resolveToolbarDensity(288, 59, 168)).toBe('more')
  })

  it('collapses into the More menu when available width is too narrow for two icons and supports Escape', async () => {
    const originalResizeObserver = globalThis.ResizeObserver
    const ResizeObserverStub: typeof ResizeObserver = class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    globalThis.ResizeObserver = ResizeObserverStub

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.composerCard !== undefined) return new DOMRect(0, 0, 260, 100)
      if (this.dataset.testRow !== undefined) return new DOMRect(0, 0, 240, 40)
      if (this.dataset.testSibling !== undefined) return new DOMRect(0, 0, 195, 32)
      return new DOMRect(0, 0, 0, 0)
    })

    try {
      const actions = createActions()
      render(
        <div data-composer-card="">
          <div data-test-row="">
            <div data-test-tools="">
              <span data-test-sibling="">+</span>
              <FreeChatToolbar sessionId={sid('s-narrow')} actions={actions} t={translateZh} />
            </div>
          </div>
        </div>,
      )

      const moreBtn = await screen.findByRole('button', { name: zh.moreButtonAria })
      expect(moreBtn.getAttribute('aria-expanded')).toBe('false')
      expect(screen.queryByRole('button', { name: zh.knowledgeButtonAria })).toBeNull()

      fireEvent.click(moreBtn)
      expect(moreBtn.getAttribute('aria-expanded')).toBe('true')
      const menu = screen.getByRole('menu', { name: zh.morePopoverTitle })
      const knowledgeItem = () => within(screen.getByRole('menu', { name: zh.morePopoverTitle }))
        .getByRole('menuitem', { name: zh.knowledgeButton })
      expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: zh.knowledgeButton }))
      fireEvent.click(knowledgeItem())
      expect(await screen.findByText(zh.knowledgePopoverTitle)).toBeTruthy()
      const back = screen.getByRole('button', { name: new RegExp(zh.moreBack) })
      expect(document.activeElement).toBe(back)

      fireEvent.click(back)
      expect(document.activeElement).toBe(knowledgeItem())

      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(moreBtn)
    } finally {
      rectSpy.mockRestore()
      globalThis.ResizeObserver = originalResizeObserver
    }
  })
})
