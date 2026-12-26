// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExtensionSettings, type ExtensionActions } from '../src/client/ExtensionSettings.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

async function* watch<T>(value: T, signal: AbortSignal) {
  yield value
  if (!signal.aborted) await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
}

function mount() {
  const actions = {
    skills: vi.fn<ExtensionActions['skills']>().mockResolvedValue([{ id: 'one', name: 'draft', source: 'hua', enabled: true }]),
    install: vi.fn<ExtensionActions['install']>().mockResolvedValue(undefined),
    change: vi.fn<ExtensionActions['change']>().mockResolvedValue(undefined),
    status: signal => watch([{ name: 'editor', configured: true,
      status: { state: 'failed', reason: 'gave-up', lastError: 'Connection refused' } }] as const, signal),
    save: vi.fn<ExtensionActions['save']>().mockResolvedValue(undefined),
    changeServer: vi.fn<ExtensionActions['changeServer']>().mockResolvedValue(undefined),
  } satisfies ExtensionActions
  render(<ExtensionSettings actions={actions} t={key => zh[key]} />)
  return actions
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

it('shows the connection failure and sends switches and confirmed removal', async () => {
  const actions = mount()
  await screen.findByText('Connection refused')
  fireEvent.click(screen.getAllByText(zh.extDisable)[0]!)
  expect(actions.change).toHaveBeenCalledWith('one', 'disable')
  await waitFor(() => { expect(screen.getAllByText(zh.extDisable)[1]?.hasAttribute('disabled')).toBe(false) })
  fireEvent.click(screen.getAllByText(zh.extDisable)[1]!)
  expect(actions.changeServer).toHaveBeenCalledWith('editor', 'disable')
  await waitFor(() => { expect(screen.getAllByText(zh.extRemove)[1]?.hasAttribute('disabled')).toBe(false) })
  fireEvent.click(screen.getAllByText(zh.extRemove)[1]!)
  expect(actions.changeServer).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText(zh.extConfirm))
  await waitFor(() => { expect(actions.changeServer).toHaveBeenCalledWith('editor', 'remove') })
})

it.each([true, false])('stores credentials only in the secret fields (HTTP: %s)', async http => {
  const actions = mount()
  await screen.findByText('Connection refused')
  fireEvent.click(screen.getByText(zh.extServer))
  fill(zh.extName, 'editor-two')
  if (http) {
    fireEvent.click(screen.getByRole('button', { name: `${zh.extTransport} ${zh.extCommand}` }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'HTTP' }))
    fill(zh.extUrl, 'https://example.test/mcp')
  } else {
    fill(zh.extCommand, 'node')
    fill(zh.extArgs, 'server.js\n--stdio')
    fill(zh.extVariable, 'EDITOR_TOKEN')
  }
  fill(zh.extSecret, 'fixture-only')
  fireEvent.click(screen.getByLabelText(zh.extConsent))
  fireEvent.click(screen.getByText(zh.extServer))
  await waitFor(() => { expect(actions.save).toHaveBeenCalledTimes(1) })
  const [draft] = actions.save.mock.calls[0]!
  expect(draft).toMatchObject(http
    ? { transport: 'streamable-http', endpoint: 'https://example.test/mcp', secret: 'fixture-only' }
    : { transport: 'stdio', args: ['server.js', '--stdio'], variable: 'EDITOR_TOKEN', secret: 'fixture-only' })
  expect(JSON.stringify([draft.endpoint, draft.args])).not.toContain('fixture-only')
})
