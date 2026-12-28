import { fileURLToPath } from 'node:url'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'

function huaEntries(runtime?: 'web' | 'cli') {
  const layers = ['packages/bundle/base', 'packages/bundle/web-app', 'hua/bundle/hua-base'].map(bundle =>
    loadOverlayPatches('hua-keychain-test', fileURLToPath(new URL(`../../../../../${bundle}/cordis.patch.yml`, import.meta.url))),
  )
  if (runtime === 'web') {
    layers.push(loadOverlayPatches('hua-keychain-test', fileURLToPath(new URL('../../../../bundle/hua-web/cordis.patch.yml', import.meta.url))))
  }
  if (runtime === 'cli') {
    layers.push([{ id: 'credentials-keychain', disabled: true }, { insert: [{ id: 'hua-run-credentials', name: '@hua/cli-run/credentials' }] }])
    layers.push(loadOverlayPatches('hua-keychain-test', fileURLToPath(new URL('../../../../bundle/hua-base/cli-credentials.patch.yml', import.meta.url))))
  }
  return composeEntries(layers)
}

it('replaces the local credential store only in the Hua profile', () => {
  const providers = huaEntries().filter(entry =>
    entry.name === '@deepseek-ai/dsh-credentials-local' || entry.name === '@hua/credentials-keychain',
  )
  expect(providers.filter(entry => !entry.disabled).map(entry => entry.name)).toEqual(['@hua/credentials-keychain'])
  expect(providers).toContainEqual(expect.objectContaining({ name: '@deepseek-ai/dsh-credentials-local', disabled: true }))
})

it('keeps persistent browser signing secrets out of the Hua keychain at Host startup', () => {
  const entries = huaEntries()
  expect(entries.filter(entry => entry.name === '@deepseek-ai/dsh-host-authentication-token')).toEqual([
    expect.objectContaining({ id: 'authentication-token', disabled: true }),
  ])
  expect(entries.filter(entry => entry.name === '@deepseek-ai/dsh-client-remote-connection')).toEqual([
    expect.objectContaining({ id: 'remote-connection', disabled: true }),
  ])
})

it.each(['web', 'cli'] as const)('uses the encrypted provider alone in %s', runtime => {
  const providers = huaEntries(runtime).filter(entry =>
    ['credentials', 'credentials-keychain', 'hua-run-credentials'].includes(entry.id ?? '') && !entry.disabled,
  )
  expect(providers).toMatchObject([{ name: '@hua/credentials-keychain', config: { runtime } }])
})
