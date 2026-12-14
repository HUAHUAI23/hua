// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { AccountSnapshot } from '@hua/account/types'
import { AccountSection, type AccountSectionInjected } from '../src/client/section.tsx'
import { en, zh } from '../src/client/locales.ts'

function setup(state: AccountSnapshot, operations: Partial<AccountSectionInjected['actions']> = {}) {
  let current = state
  const listeners = new Set<() => void>()
  const actions: AccountSectionInjected['actions'] = {
    getSnapshot: () => current,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    startSignIn: vi.fn(async () => {}), cancelSignIn: vi.fn(async () => {}), retry: vi.fn(async () => {}), signOut: vi.fn(async () => {}),
    ...operations,
  }
  const update = (next: AccountSnapshot): void => { current = next; for (const listener of listeners) listener() }
  const t = (key: keyof typeof en): string => en[key]
  const view = render(<AccountSection close={() => {}} actions={actions} t={t} />)
  return { view, actions, update }
}

const empty: AccountSnapshot = { phase: 'signed-out', user: null, accountId: null, tier: null, login: null, error: null }

it('starts a browser authorization from the signed-out account page', () => {
  const test = setup(empty)
  fireEvent.click(screen.getByRole('button', { name: en.signIn }))
  expect(test.actions.startSignIn).toHaveBeenCalledOnce()
})

it('shows the browser code and cancels the matching authorization', () => {
  const cancel = vi.fn(async () => {})
  const test = setup({ ...empty, phase: 'authorizing', login: { id: 'attempt-1', userCode: 'ABCD-EFGH', verifyUrl: 'https://cloud.example/auth?user_code=ABCD-EFGH', expiresAt: Date.now() + 60_000 } }, { cancelSignIn: cancel })
  expect(screen.getByText('ABCD-EFGH')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  expect(cancel).toHaveBeenCalledWith('attempt-1')
  test.update(empty)
})

it('shows signed-in account and tier and signs out', () => {
  const signOut = vi.fn(async () => {})
  setup({ ...empty, phase: 'signed-in', user: { id: 'user-1', displayName: 'Hua Test' }, accountId: 'account-1', tier: 'free' }, { signOut })
  expect(screen.getByText(/Hua Test/u)).toBeTruthy()
  expect(screen.getByText(/Membership: free/u)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.signOut }))
  expect(signOut).toHaveBeenCalledOnce()
})

it('shows actionable offline copy and follows Chinese locale copy', () => {
  setup({ ...empty, phase: 'offline', error: 'network' })
  expect(screen.getByRole('alert').textContent).toContain(en.offline)
  const t = (key: keyof typeof en): string => zh[key]
  expect(t('offline')).toBe('账号服务暂时不可用，本地创作不受影响')
})
