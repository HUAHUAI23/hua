// @vitest-environment jsdom
import { openTestDatabase } from '@hua/db'
import { createPromptPacksService, PROMPT_PACK_MIGRATIONS } from '@hua/prompt-packs'
import type {
  PromptChainKey,
  PromptLocale,
  PromptModuleInput,
  PromptModuleVersion,
  SelectedPromptModule,
} from '@hua/prompt-packs/types'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  PromptModulesSettingsSection,
  en,
  zh,
  type ModelsSettingsLocaleKey,
  type PromptModulesSettingsActions,
} from '../src/client/index.ts'

afterEach(() => { cleanup() })

const screenplayZhModules: readonly SelectedPromptModule[] = [
  {
    packageId: 'A', activeRev: 1,
    key: 'role',
    name: '编剧角色',
    content: '你是一名专业影视编剧。',
    isEnabled: true,
    digest: 'digest-role-1',
    source: 'default',
    rev: null,
  },
  {
    packageId: 'A', activeRev: 1,
    key: 'pacing',
    name: '节奏控制',
    content: '保持紧凑叙事节奏。',
    isEnabled: true,
    digest: 'digest-pacing-2',
    source: 'override',
    rev: 2,
  },
]

const styleEnModules: readonly SelectedPromptModule[] = [
  {
    packageId: 'A', activeRev: 1,
    key: 'visual_tone',
    name: 'Visual tone',
    content: 'Describe concrete lighting, palette, and lens texture.',
    isEnabled: true,
    digest: 'digest-style-en-1',
    source: 'default',
    rev: null,
  },
]

const translateEn = (key: ModelsSettingsLocaleKey): string => en[key]
const translateZh = (key: ModelsSettingsLocaleKey): string => zh[key]

function createWatchChannel() {
  const queue: (readonly SelectedPromptModule[])[] = []
  let ready = Promise.withResolvers<undefined>()
  let aborted = false
  const watch: NonNullable<PromptModulesSettingsActions['watch']> = async function* (_chain, _locale, signal) {
    const onAbort = () => {
      aborted = true
      ready.resolve(undefined)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      while (!signal.aborted) {
        const next = queue.shift()
        if (next) yield next
        else {
          await ready.promise
          ready = Promise.withResolvers<undefined>()
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
  return {
    isAborted: () => aborted,
    emit(snapshot: readonly SelectedPromptModule[]) {
      queue.push(snapshot)
      ready.resolve(undefined)
    },
    watch,
  }
}

describe('PromptModulesSettingsSection', () => {
  it('renders loading state and then editable modules with revision badges and locked system/output protocols', async () => {
    let resolveList!: (value: readonly SelectedPromptModule[]) => void
    const list = vi.fn(() => new Promise<readonly SelectedPromptModule[]>(resolve => { resolveList = resolve }))
    const actions: PromptModulesSettingsActions = {
      list,
      save: vi.fn(),
      reset: vi.fn(),
    }

    render(<PromptModulesSettingsSection actions={actions} t={translateEn} />)

    expect(screen.getByRole('status')).toBeTruthy()
    expect(screen.getByText(en.promptsLoadingTitle)).toBeTruthy()
    expect(list).toHaveBeenCalledWith('writing.screenplay', 'zh-Hans')

    await act(async () => {
      resolveList(screenplayZhModules)
    })

    // System and output protocol layers are strictly read-only and non-editable
    const systemProtocol = await screen.findByTestId('prompt-protocol-system')
    const outputProtocol = screen.getByTestId('prompt-protocol-output')
    expect(systemProtocol.getAttribute('aria-readonly')).toBe('true')
    expect(outputProtocol.getAttribute('aria-readonly')).toBe('true')
    expect(within(systemProtocol).getByText(en.promptsProtocolSystemTitle)).toBeTruthy()
    expect(within(systemProtocol).getByText(en.promptsProtocolLockedBadge)).toBeTruthy()
    expect(within(outputProtocol).getByText(en.promptsProtocolOutputTitle)).toBeTruthy()
    expect(systemProtocol.querySelectorAll('textarea, input, button, select')).toHaveLength(0)
    expect(outputProtocol.querySelectorAll('textarea, input, button, select')).toHaveLength(0)

    // Editable middle layer displays modules with source and revision badges
    const cards = screen.getAllByTestId('prompt-module-card')
    expect(cards).toHaveLength(2)
    expect(within(cards[0]!).getByText('编剧角色')).toBeTruthy()
    expect(within(cards[0]!).getByText('role')).toBeTruthy()
    expect(within(cards[0]!).getByTestId('prompt-module-rev').textContent).toBe(en.promptsModuleRevNone)
    expect(within(cards[0]!).getByText(en.promptsModuleSourceDefault)).toBeTruthy()

    expect(within(cards[1]!).getByText('节奏控制')).toBeTruthy()
    expect(within(cards[1]!).getByTestId('prompt-module-rev').textContent).toBe(`${en.promptsModuleRevPrefix} 2`)
    expect(within(cards[1]!).getByText(en.promptsModuleSourceOverride)).toBeTruthy()
  })

  it('switches chain and locale selectors and queries Host with updated parameters', async () => {
    const list = vi.fn(async (chain: PromptChainKey, locale: PromptLocale) =>
      chain === 'style.bind' && locale === 'en' ? styleEnModules : screenplayZhModules)

    render(<PromptModulesSettingsSection actions={{ list, save: vi.fn(), reset: vi.fn() }} t={translateEn} />)

    await screen.findByText('编剧角色')

    fireEvent.click(screen.getByRole('tab', { name: en.promptsChainStyle }))
    await waitFor(() => {
      expect(list).toHaveBeenCalledWith('style.bind', 'zh-Hans')
    })

    fireEvent.click(screen.getByRole('radio', { name: en.promptsLocaleEn }))
    expect(await screen.findByText('Visual tone')).toBeTruthy()
    expect(list).toHaveBeenLastCalledWith('style.bind', 'en')
  })

  it('edits content, toggles disabled state, saves override, and resets back to built-in default', async () => {
    const savedState: SelectedPromptModule = {
      ...screenplayZhModules[0]!,
      content: '你是一名电影编剧，偏重写实风格。',
      isEnabled: false,
      source: 'override',
      rev: 1,
    }
    const resetState: SelectedPromptModule = {
      ...screenplayZhModules[0]!,
      source: 'default',
      rev: 2,
    }
    const list = vi.fn(async () => screenplayZhModules)
    const save = vi.fn(async () => savedState)
    const reset = vi.fn(async () => resetState)

    render(<PromptModulesSettingsSection actions={{ list, save, reset }} t={translateEn} />)

    const cards = await screen.findAllByTestId('prompt-module-card')
    const firstCard = cards[0]!

    // Default module cannot be reset before an override exists
    const resetBtn = within(firstCard).getByRole('button', { name: en.promptsModuleActionReset }) as HTMLButtonElement
    expect(resetBtn.disabled).toBe(true)

    // Edit content and disable module
    const textarea = within(firstCard).getByRole('textbox')
    fireEvent.change(textarea, { target: { value: savedState.content } })
    const toggle = within(firstCard).getByRole('switch')
    fireEvent.click(toggle)

    expect(within(firstCard).getByText(en.promptsModuleUnsavedBadge)).toBeTruthy()
    expect(within(firstCard).getByText(en.promptsModuleDisabledBadge)).toBeTruthy()

    const saveBtn = within(firstCard).getByRole('button', { name: en.promptsModuleActionSave })
    fireEvent.click(saveBtn)

    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        'writing.screenplay',
        'zh-Hans',
        'role',
        { content: savedState.content, isEnabled: false },
        { packageId: 'A', activeRev: 1, rev: null },
      )
    })

    expect(await within(firstCard).findByText(`${en.promptsModuleRevPrefix} 1`)).toBeTruthy()
    expect(within(firstCard).getByText(en.promptsModuleSourceOverride)).toBeTruthy()

    // Reset to default now enabled
    const enabledResetBtn = within(firstCard).getByRole('button', { name: en.promptsModuleActionReset }) as HTMLButtonElement
    expect(enabledResetBtn.disabled).toBe(false)
    fireEvent.click(enabledResetBtn)

    await waitFor(() => {
      expect(reset).toHaveBeenCalledWith('writing.screenplay', 'zh-Hans', 'role', { packageId: 'A', activeRev: 1, rev: 1 })
    })
    expect(await within(firstCard).findByText(`${en.promptsModuleRevPrefix} 2`)).toBeTruthy()
    expect(within(firstCard).getByText(en.promptsModuleSourceDefault)).toBeTruthy()
    expect(within(firstCard).getByRole<HTMLTextAreaElement>('textbox').value).toBe(screenplayZhModules[0]!.content)
  })

  it('preserves unsaved draft on revision conflict and supports both syncing revision and reloading latest', async () => {
    const serverRev3: SelectedPromptModule = {
      ...screenplayZhModules[1]!,
      content: '来自其他窗口的修订 v3。',
      isEnabled: true,
      source: 'override',
      rev: 3,
    }
    const serverRev4: SelectedPromptModule = {
      ...serverRev3,
      content: '我的本地草稿（合并后保存）。',
      isEnabled: false,
      rev: 4,
    }
    const serverRev5: SelectedPromptModule = {
      ...serverRev3,
      content: '来自其他窗口的修订 v5。',
      isEnabled: true,
      rev: 5,
    }
    const list = vi.fn<() => Promise<readonly SelectedPromptModule[]>>()
      .mockResolvedValueOnce(screenplayZhModules)
      .mockResolvedValueOnce([screenplayZhModules[0]!, serverRev3])
      .mockResolvedValueOnce([screenplayZhModules[0]!, serverRev5])
    const conflictError = Object.assign(new Error('HUA_PROMPT_PACK_REV_CONFLICT'), {
      code: 'HUA_PROMPT_PACK_REV_CONFLICT',
    })
    const save = vi.fn<(
      chain: PromptChainKey,
      locale: PromptLocale,
      moduleKey: string,
      input: PromptModuleInput,
      expected: PromptModuleVersion,
    ) => Promise<SelectedPromptModule>>()
      .mockRejectedValueOnce(conflictError)
      .mockResolvedValueOnce(serverRev4)
      .mockRejectedValueOnce(conflictError)

    render(<PromptModulesSettingsSection actions={{ list, save, reset: vi.fn() }} t={translateEn} />)

    const cards = await screen.findAllByTestId('prompt-module-card')
    const pacingCard = cards[1]!

    // Edit draft and disable module
    const textarea = within(pacingCard).getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: serverRev4.content } })
    fireEvent.click(within(pacingCard).getByRole('switch'))
    fireEvent.click(within(pacingCard).getByRole('button', { name: en.promptsModuleActionSave }))

    // Conflict banner appears and draft is preserved
    const conflictBanner = await within(pacingCard).findByTestId('prompt-module-conflict')
    expect(within(conflictBanner).getByText(en.promptsModuleConflictTitle)).toBeTruthy()
    expect(textarea.value).toBe(serverRev4.content)
    expect(within(pacingCard).getByRole<HTMLInputElement>('switch').checked).toBe(false)

    // Sync revision & keep draft -> baseline rev advances to 3 while draft stays intact
    fireEvent.click(within(conflictBanner).getByRole('button', { name: en.promptsModuleConflictReloadKeepDraft }))
    await waitFor(() => {
      expect(within(pacingCard).getByTestId('prompt-module-rev').textContent).toBe(`${en.promptsModuleRevPrefix} 3`)
    })
    expect(within(pacingCard).queryByTestId('prompt-module-conflict')).toBeNull()
    expect(textarea.value).toBe(serverRev4.content)

    // Saving again now sends expectedRev = 3 and succeeds
    fireEvent.click(within(pacingCard).getByRole('button', { name: en.promptsModuleActionSave }))
    await waitFor(() => {
      expect(save).toHaveBeenLastCalledWith(
        'writing.screenplay',
        'zh-Hans',
        'pacing',
        { content: serverRev4.content, isEnabled: false },
        { packageId: 'A', activeRev: 1, rev: 3 },
      )
    })
    expect(await within(pacingCard).findByText(`${en.promptsModuleRevPrefix} 4`)).toBeTruthy()

    // Trigger another conflict and click Reload latest -> draft is replaced with server snapshot
    fireEvent.change(textarea, { target: { value: '会被重载放弃的草稿' } })
    fireEvent.click(within(pacingCard).getByRole('button', { name: en.promptsModuleActionSave }))
    const secondConflict = await within(pacingCard).findByTestId('prompt-module-conflict')
    expect(textarea.value).toBe('会被重载放弃的草稿')

    fireEvent.click(within(secondConflict).getByRole('button', { name: en.promptsModuleConflictReloadLatest }))
    await waitFor(() => {
      expect(textarea.value).toBe(serverRev5.content)
    })
    expect(within(pacingCard).queryByTestId('prompt-module-conflict')).toBeNull()
    expect(within(pacingCard).getByTestId('prompt-module-rev').textContent).toBe(`${en.promptsModuleRevPrefix} 5`)
  })

  it.each(['先收到订阅', '先收到保存结果'])('%s时，依次保存内置包的两个草稿只创建一个个人包', async order => {
    const { database, cleanup: close } = openTestDatabase()
    onTestFinished(close)
    database.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' })
    database.registerBackupTable({ table: 'prompt_packages', entityType: 'prompt_package' })
    database.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS)
    const service = createPromptPacksService(database)
    const channel = createWatchChannel()
    const firstReply = Promise.withResolvers<undefined>()
    const actions: PromptModulesSettingsActions = {
      list: async (...args) => service.list(...args),
      save: async (...args) => {
        const saved = service.save(...args)
        await firstReply.promise
        return saved
      },
      reset: async (...args) => service.reset(...args),
      watch: channel.watch,
    }
    render(<PromptModulesSettingsSection actions={actions} t={translateZh} />)
    const cards = await screen.findAllByTestId('prompt-module-card')
    const first = within(cards[0]!)
    const second = within(cards[1]!)
    const secondText = second.getByRole<HTMLTextAreaElement>('textbox')
    fireEvent.change(first.getByRole('textbox'), { target: { value: '第一处修改' } })
    fireEvent.change(secondText, { target: { value: '第二处修改' } })
    const saveButton = { name: zh.promptsModuleActionSave }
    fireEvent.click(first.getByRole('button', saveButton))
    const snapshot = service.list('writing.screenplay', 'zh-Hans')
    if (order === '先收到订阅') await act(async () => { channel.emit(snapshot) })
    await act(async () => { firstReply.resolve(undefined) })
    if (order === '先收到保存结果') await act(async () => { channel.emit(snapshot) })

    expect(secondText.value).toBe('第二处修改')
    expect(second.queryByRole('alert')).toBeNull()
    const save = second.getByRole<HTMLButtonElement>('button', saveButton)
    expect(save.disabled).toBe(false)
    await act(async () => { fireEvent.click(save) })
    const personal = service.catalog().packages.filter(pack => !pack.builtin)
    expect(personal).toHaveLength(1)
    expect(personal[0]).toMatchObject({ active: true, id: snapshot[0]!.packageId })
    expect(service.list('writing.screenplay', 'zh-Hans').slice(0, 2).map(item => item.content))
      .toEqual(['第一处修改', '第二处修改'])
  })

  it('同键同修订号切包时保留草稿，重载后只显示新包正文', async () => {
    const channel = createWatchChannel()
    const original = screenplayZhModules[1]!
    const other = { ...original, packageId: 'B', activeRev: 2, content: 'B 正文' }
    const list = vi.fn().mockResolvedValueOnce([original]).mockResolvedValue([other])
    render(<PromptModulesSettingsSection actions={{ list, save: vi.fn(), reset: vi.fn(), watch: channel.watch }} t={translateZh} />)
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox')
    fireEvent.change(textarea, { target: { value: 'A 草稿' } })
    await act(async () => { channel.emit([other]) })
    expect(await screen.findByText(zh.promptsModulePackageConflict)).toBeTruthy()
    expect(textarea.value).toBe('A 草稿')
    for (const name of [zh.promptsModuleConflictReloadKeepDraft, zh.promptsModuleActionSave, zh.promptsModuleActionReset]) {
      expect(screen.getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(true)
    }
    fireEvent.click(screen.getByRole('button', { name: zh.promptsModuleConflictReloadLatest }))
    await waitFor(() => { expect(textarea.value).toBe('B 正文') })
  })

  it('preserves dirty draft and raises conflict when watch stream delivers a newer server revision', async () => {
    const channel = createWatchChannel()
    const list = vi.fn(async () => screenplayZhModules)

    const { unmount } = render(
      <PromptModulesSettingsSection
        actions={{ list, save: vi.fn(), reset: vi.fn(), watch: channel.watch }}
        t={translateEn}
      />,
    )

    const cards = await screen.findAllByTestId('prompt-module-card')
    const roleCard = cards[0]!
    const pacingCard = cards[1]!

    // Edit pacing module locally so it becomes dirty, leave role module clean
    const pacingTextarea = within(pacingCard).getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(pacingTextarea, { target: { value: '本地未保存的节奏草稿' } })

    const updatedRole: SelectedPromptModule = {
      ...screenplayZhModules[0]!,
      content: '远端更新后的编剧角色。',
      source: 'override',
      rev: 1,
    }
    const updatedPacing: SelectedPromptModule = {
      ...screenplayZhModules[1]!,
      content: '远端更新后的节奏控制。',
      source: 'override',
      rev: 5,
    }

    await act(async () => {
      channel.emit([updatedRole, updatedPacing])
    })

    // Clean module updates automatically
    await waitFor(() => {
      expect(within(roleCard).getByRole<HTMLTextAreaElement>('textbox').value).toBe(updatedRole.content)
    })
    expect(within(roleCard).getByTestId('prompt-module-rev').textContent).toBe(`${en.promptsModuleRevPrefix} 1`)

    // Dirty module keeps draft and surfaces conflict banner
    expect(pacingTextarea.value).toBe('本地未保存的节奏草稿')
    expect(within(pacingCard).getByTestId('prompt-module-conflict')).toBeTruthy()

    unmount()
    expect(channel.isAborted()).toBe(true)
  })

  it('validates empty content, supports load error retry, and renders Chinese copy', async () => {
    const list = vi.fn<() => Promise<readonly SelectedPromptModule[]>>()
      .mockRejectedValueOnce(new Error('host offline'))
      .mockResolvedValueOnce(screenplayZhModules)

    render(<PromptModulesSettingsSection actions={{ list, save: vi.fn(), reset: vi.fn() }} t={translateZh} />)

    expect(await screen.findByText(zh.promptsLoadErrorTitle)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh.retry }))

    const cards = await screen.findAllByTestId('prompt-module-card')
    expect(screen.getByText(zh.promptsTitle)).toBeTruthy()
    expect(screen.getByText(zh.promptsProtocolSystemTitle)).toBeTruthy()
    expect(screen.getByText(zh.promptsProtocolOutputTitle)).toBeTruthy()

    // Clearing content shows validation error and disables save button
    const textarea = within(cards[0]!).getByRole('textbox')
    fireEvent.change(textarea, { target: { value: '   ' } })
    expect(within(cards[0]!).getByText(zh.promptsErrorEmptyContent)).toBeTruthy()
    const saveBtn = within(cards[0]!).getByRole('button', { name: zh.promptsModuleActionSave }) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true)
  })

  it('clears saving and resetting busy states even when manual refresh completes while a write is in flight', async () => {
    const rev1: SelectedPromptModule = {
      ...screenplayZhModules[0]!,
      content: '初始覆盖内容 v1。',
      source: 'override',
      rev: 1,
    }
    const rev2: SelectedPromptModule = {
      ...rev1,
      content: '保存后的内容 v2。',
      rev: 2,
    }
    const rev3Reset: SelectedPromptModule = {
      ...screenplayZhModules[0]!,
      source: 'default',
      rev: 3,
    }
    let resolveSave!: (value: SelectedPromptModule) => void
    let rejectReset!: (error: Error) => void
    const list = vi.fn<() => Promise<readonly SelectedPromptModule[]>>()
      .mockResolvedValueOnce([rev1])
      .mockResolvedValueOnce([rev2])
      .mockResolvedValueOnce([rev3Reset])
    const save = vi.fn(() => new Promise<SelectedPromptModule>(resolve => { resolveSave = resolve }))
    const reset = vi.fn(() => new Promise<SelectedPromptModule>((_resolve, reject) => { rejectReset = reject }))

    render(<PromptModulesSettingsSection actions={{ list, save, reset }} t={translateEn} />)

    const card = (await screen.findAllByTestId('prompt-module-card'))[0]!
    const textarea = within(card).getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: rev2.content } })
    fireEvent.click(within(card).getByRole('button', { name: en.promptsModuleActionSave }))

    expect(textarea.disabled).toBe(true)
    expect(within(card).getByRole('button', { name: en.promptsModuleActionSaving })).toBeTruthy()

    // Click Refresh while save is still pending -> list returns rev 2
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await waitFor(() => {
      expect(list).toHaveBeenCalledTimes(2)
    })

    // Save now resolves -> card must clear busy state and adopt rev 2
    await act(async () => {
      resolveSave(rev2)
    })
    await waitFor(() => {
      expect(textarea.disabled).toBe(false)
    })
    expect(within(card).getByTestId('prompt-module-rev').textContent).toBe(`${en.promptsModuleRevPrefix} 2`)
    expect(within(card).queryByTestId('prompt-module-conflict')).toBeNull()

    // Trigger reset, refresh while reset is in flight, then reject reset with conflict
    fireEvent.click(within(card).getByRole('button', { name: en.promptsModuleActionReset }))
    expect(within(card).getByRole('button', { name: en.promptsModuleActionResetting })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await waitFor(() => {
      expect(list).toHaveBeenCalledTimes(3)
    })

    await act(async () => {
      rejectReset(Object.assign(new Error('HUA_PROMPT_PACK_REV_CONFLICT'), { code: 'HUA_PROMPT_PACK_REV_CONFLICT' }))
    })
    await waitFor(() => {
      expect(textarea.disabled).toBe(false)
    })
    expect(within(card).getByTestId('prompt-module-conflict')).toBeTruthy()
  })

  it('preserves local draft when watch initializes before initial list resolves and ignores stale snapshots', async () => {
    const channel = createWatchChannel()
    const rev1: SelectedPromptModule = {
      ...screenplayZhModules[0]!,
      content: '首帧修订 v1。',
      source: 'override',
      rev: 1,
    }
    let resolveInitialList!: (value: readonly SelectedPromptModule[]) => void
    const list = vi.fn(() => new Promise<readonly SelectedPromptModule[]>(resolve => { resolveInitialList = resolve }))

    const { unmount } = render(
      <PromptModulesSettingsSection
        actions={{ list, save: vi.fn(), reset: vi.fn(), watch: channel.watch }}
        t={translateEn}
      />,
    )

    // Watch first frame arrives before initial list
    await act(async () => {
      channel.emit([rev1])
    })

    const card = (await screen.findAllByTestId('prompt-module-card'))[0]!
    const textarea = within(card).getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '用户输入的新草稿' } })
    expect(within(card).getByText(en.promptsModuleUnsavedBadge)).toBeTruthy()

    // Initial list resolves late with the same rev 1 -> must keep draft and unsaved badge
    await act(async () => {
      resolveInitialList([rev1])
    })
    expect(textarea.value).toBe('用户输入的新草稿')
    expect(within(card).getByText(en.promptsModuleUnsavedBadge)).toBeTruthy()
    expect(within(card).queryByTestId('prompt-module-conflict')).toBeNull()

    // Stale watch frame with older rev null must not regress rev or raise conflict
    await act(async () => {
      channel.emit([screenplayZhModules[0]!])
    })
    expect(within(card).getByTestId('prompt-module-rev').textContent).toBe(`${en.promptsModuleRevPrefix} 1`)
    expect(textarea.value).toBe('用户输入的新草稿')
    expect(within(card).queryByTestId('prompt-module-conflict')).toBeNull()

    unmount()
  })

  it('adopts known latest revision or reloads from Host when discarding draft after conflict', async () => {
    const channel = createWatchChannel()
    const rev1: SelectedPromptModule = {
      ...screenplayZhModules[0]!,
      content: '修订 v1。',
      source: 'override',
      rev: 1,
    }
    const rev2: SelectedPromptModule = {
      ...rev1,
      content: '远端最新修订 v2。',
      rev: 2,
    }
    const rev3: SelectedPromptModule = {
      ...rev1,
      content: '远端最新修订 v3。',
      rev: 3,
    }
    const list = vi.fn<() => Promise<readonly SelectedPromptModule[]>>()
      .mockResolvedValueOnce([rev1])
      .mockResolvedValueOnce([rev3])
    const save = vi.fn().mockRejectedValueOnce(
      Object.assign(new Error('HUA_PROMPT_PACK_REV_CONFLICT'), { code: 'HUA_PROMPT_PACK_REV_CONFLICT' }),
    )

    const { unmount } = render(
      <PromptModulesSettingsSection
        actions={{ list, save, reset: vi.fn(), watch: channel.watch }}
        t={translateEn}
      />,
    )

    const card = (await screen.findAllByTestId('prompt-module-card'))[0]!
    const textarea = within(card).getByRole('textbox') as HTMLTextAreaElement

    // Case 1: watch already delivered rev 2 -> discarding draft immediately adopts rev 2
    fireEvent.change(textarea, { target: { value: '本地草稿 A' } })
    await act(async () => {
      channel.emit([rev2])
    })
    expect(await within(card).findByTestId('prompt-module-conflict')).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: en.promptsModuleActionDiscard }))
    expect(textarea.value).toBe(rev2.content)
    expect(within(card).getByTestId('prompt-module-rev').textContent).toBe(`${en.promptsModuleRevPrefix} 2`)
    expect(within(card).queryByTestId('prompt-module-conflict')).toBeNull()

    // Case 2: save rejects with conflict before watch delivers rev 3 -> discarding draft reloads rev 3 from Host
    fireEvent.change(textarea, { target: { value: '本地草稿 B' } })
    fireEvent.click(within(card).getByRole('button', { name: en.promptsModuleActionSave }))
    expect(await within(card).findByTestId('prompt-module-conflict')).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: en.promptsModuleActionDiscard }))
    await waitFor(() => {
      expect(textarea.value).toBe(rev3.content)
    })
    expect(within(card).getByTestId('prompt-module-rev').textContent).toBe(`${en.promptsModuleRevPrefix} 3`)
    expect(within(card).queryByTestId('prompt-module-conflict')).toBeNull()

    unmount()
  })
})
