import { fileURLToPath } from 'node:url'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'

function huaEntries() {
  const layers = ['packages/bundle/base', 'packages/bundle/web-app', 'hua/bundle/hua-base'].map(bundle =>
    loadOverlayPatches('hua-keychain-test', fileURLToPath(new URL(`../../../../../${bundle}/cordis.patch.yml`, import.meta.url))),
  )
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
