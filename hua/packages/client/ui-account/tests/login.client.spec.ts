import type { Context } from '@deepseek-ai/cordis'
import type { AccountSnapshot } from '@hua/account/types'
import { expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'
import type { AccountSectionInjected } from '../src/client/section.tsx'

it('keeps the signed-in account when the device code response arrives after authorization', async () => {
  const initial: AccountSnapshot = { phase: 'signed-out', user: null, accountId: null, tier: null, login: null, error: null }
  const authorizing: AccountSnapshot = {
    ...initial, phase: 'authorizing',
    login: { id: 'attempt', userCode: 'ABCD-EFGH', verifyUrl: 'https://example.org/device', expiresAt: Date.now() + 60000 },
  }
  const member: AccountSnapshot = {
    ...initial, phase: 'signed-in', user: { id: 'user-1', displayName: '林青' }, accountId: 'account-1', tier: 'pro',
  }
  const started = Promise.withResolvers<AccountSnapshot>()
  const authorized = Promise.withResolvers<AccountSnapshot>()
  const response = Promise.withResolvers<AccountSnapshot>()
  const register = vi.fn<(slot: { name: string; inject: () => AccountSectionInjected }) => void>()
  const context = {
    inject: (_services: string[], run: (ctx: Context) => void) => { run(context as never) },
    locale: { register: vi.fn(), bind: () => (key: string) => key, getLocale: () => ({ active: 'zh' }) },
    provide: vi.fn(),
    on: vi.fn(),
    slots: { inject: (_name: string, run: () => void) => { run() }, register },
    effect: (run: () => void) => { run() },
    remote: {
      $mount: async () => vi.fn(),
      $stream: async function* ({ name }: { name: string }) {
        if (name !== 'account') return
        yield { value: initial, accept: vi.fn() }
        yield { value: await started.promise, accept: vi.fn() }
        yield { value: member, accept: () => { authorized.resolve(member) } }
      },
      huaEntitlements: { state: async () => ({ ok: false }) },
      huaAccount: {
        state: async () => ({ ok: true, value: initial }),
        startSignIn: async () => {
          started.resolve(authorizing)
          return { ok: true, value: await response.promise }
        },
      },
    },
  }
  const release = await apply(context as never)
  const { actions } = register.mock.calls.find(([slot]) => slot.name === 'settings.section')![0].inject()
  const pending = actions.startSignIn()
  await authorized.promise
  expect(actions.getSnapshot()).toEqual(member)
  response.resolve(authorizing)
  await pending
  expect(actions.getSnapshot()).toEqual(member)
  await release()
})
