// @vitest-environment jsdom
/** Exercise the actual editor and local chain job with a keyless model stream. */
import type { PromptPacks, PromptChainKey } from '@hua/prompt-packs'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PromptModulesSettingsSection, createPriceFocus, zh, type ModelsSettingsLocaleKey } from '../src/client/index.ts'
import { remote } from './prompt-fixture.client.ts'

afterEach(cleanup)
const t = (key: ModelsSettingsLocaleKey) => zh[key]

async function library(deepLink = false) {
  // Keep the Host's Cordis services out of the client TypeScript program.
  const { storyboardHost } = await vi.importActual<{
    storyboardHost: () => { packs: PromptPacks; runStoryboard: () => Promise<string | undefined> }
  }>('./prompt-storyboard.host.ts')
  const { packs, runStoryboard } = storyboardHost()
  const actions = remote(packs)
  const focus = createPriceFocus<PromptChainKey>()
  if (deepLink) focus.request('writing.storyboard')
  render(<PromptModulesSettingsSection actions={actions} t={t} locale="zh-Hans" focus={focus} />)
  return { runStoryboard, actions, packs }
}

it('edits the built-in storyboard and sends the saved text through a real storyboard job', { timeout: 30000 }, async () => {
  const { runStoryboard, packs } = await library()
  fireEvent.click(await screen.findByText('编辑'))
  fireEvent.click(await screen.findByText('写分镜'))
  const body = (await screen.findAllByLabelText(/^模块正文/))[0]!
  const custom = '人物始终持有那把旧铜钥匙。'
  fireEvent.change(body, { target: { value: custom } })
  await screen.findByText('保存中…')
  await screen.findByText('我的版本', {}, { timeout: 5000 })
  expect(packs.readPackage('builtin', 'writing.storyboard', 'zh-Hans').modules[0]!.content).not.toBe(custom)
  fireEvent.click(screen.getByText('完整预览'))
  await screen.findByText(text => text.includes(custom))

  expect(await runStoryboard()).toContain(custom)
})

it('opens a capability directly, preserves the draft on failure and restores defaults without deleting the copy', async () => {
  const { actions, packs } = await library(true)
  vi.spyOn(actions, 'replaceModules').mockRejectedValueOnce(new Error('busy'))
  const body = (await screen.findAllByLabelText(/^模块正文/))[0]!
  fireEvent.change(body, { target: { value: '长镜头' } })
  await screen.findByText(zh.packFailed)
  expect(screen.getByDisplayValue('长镜头')).toBe(body)
  fireEvent.click(screen.getByText(zh.retry))
  await screen.findByText('我的版本', {}, { timeout: 5000 })
  fireEvent.click(screen.getByLabelText('关闭'))
  fireEvent.click(await screen.findByText('恢复默认'))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '恢复默认' }))
  await waitFor(() => { expect(packs.capture('writing.storyboard', 'zh-Hans').pack.builtin).toBe(true) })
  expect(packs.catalog().packages).toHaveLength(2)
})

it('serializes changes during a pending write and keeps newly added modules editable', async () => {
  const { actions, packs } = await library(true)
  const gate = Promise.withResolvers<undefined>()
  const replace = actions.replaceModules.bind(actions)
  const writes = vi.spyOn(actions, 'replaceModules').mockImplementationOnce(async (...args) => {
    await gate.promise
    return replace(...args)
  })
  await screen.findByText(zh.kitAddModule)
  fireEvent.click(screen.getByText(zh.kitAddModule))
  const extra = screen.getByLabelText('模块正文 · 新模块')
  fireEvent.change(extra, { target: { value: '长镜头' } })
  await waitFor(() => { expect(writes).toHaveBeenCalledOnce() })
  fireEvent.change(extra, { target: { value: '保持长镜头' } })
  gate.resolve(undefined)
  await waitFor(() => { expect(writes).toHaveBeenCalledTimes(2) }, { timeout: 5000 })
  await screen.findByText('已保存')
  expect(packs.capture('writing.storyboard', 'zh-Hans').modules.at(-1)?.content).toBe('保持长镜头')
  expect(packs.catalog().packages).toHaveLength(2)
})
