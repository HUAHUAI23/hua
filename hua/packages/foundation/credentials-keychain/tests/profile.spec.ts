import { fileURLToPath } from 'node:url'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'

it('replaces the local credential store only in the Hua profile', () => {
  const layers = ['packages/bundle/base', 'packages/bundle/web-app', 'hua/bundle/hua-base'].map(bundle =>
    loadOverlayPatches('hua-keychain-test', fileURLToPath(new URL(`../../../../../${bundle}/cordis.patch.yml`, import.meta.url))),
  )
  const providers = composeEntries(layers).filter(entry =>
    entry.name === '@deepseek-ai/dsh-credentials-local' || entry.name === '@hua/credentials-keychain',
  )
  expect(providers.filter(entry => !entry.disabled).map(entry => entry.name)).toEqual(['@hua/credentials-keychain'])
  expect(providers).toContainEqual(expect.objectContaining({ name: '@deepseek-ai/dsh-credentials-local', disabled: true }))
})
