import { fileURLToPath } from 'node:url'
import { interpolate } from '@deepseek-ai/cordis-plugin-loader'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'

function huaEntries(runtime?: 'web' | 'cli' | 'desktop-cli') {
  const bundles = ['packages/bundle/base', 'packages/bundle/web-app', 'hua/bundle/hua-base']
  if (runtime === 'cli' || runtime === 'desktop-cli') bundles.push('packages/bundle/headless', 'hua/bundle/hua-run')
  const layers = bundles.map(bundle =>
    loadOverlayPatches('hua-keychain-test', fileURLToPath(new URL(`../../../../../${bundle}/cordis.patch.yml`, import.meta.url))),
  )
  if (runtime === 'web') {
    layers.push(loadOverlayPatches('hua-keychain-test', fileURLToPath(new URL('../../../../bundle/hua-web/cordis.patch.yml', import.meta.url))))
  }
  if (runtime === 'cli') {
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

it.each([
  { electron: '44', mode: '1', id: 'credentials-keychain' },
  { electron: undefined, mode: '1', id: 'hua-run-credentials' },
  { electron: '44', mode: undefined, id: 'hua-run-credentials' },
])('selects just one provider for Electron $electron with node mode $mode', ({ electron, mode, id }) => {
  const environment = { process: { versions: { electron }, env: { ELECTRON_RUN_AS_NODE: mode } } }
  const providers = huaEntries('desktop-cli').filter(entry =>
    ['credentials', 'credentials-keychain', 'hua-run-credentials'].includes(entry.id ?? '') && !interpolate(environment, entry.disabled),
  )
  expect(providers.map(entry => entry.id)).toEqual([id])
  if (id === 'credentials-keychain') expect(providers[0]?.config).toMatchObject({ runtime: 'desktop-cli' })
})
