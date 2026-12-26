/** Desktop and browser share the Hua profile. Evaluate its shipped gates with each Host identity. */
import { fileURLToPath } from 'node:url'
import { evaluate } from '@deepseek-ai/cordis-plugin-loader'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'

const patches = (bundle: string) =>
  loadOverlayPatches('hua', fileURLToPath(new URL(`../../../${bundle}/cordis.patch.yml`, import.meta.url)))
const profile = composeEntries(['packages/bundle/base', 'packages/bundle/web-app', 'hua/bundle/hua-base'].map(patches))
const optional = composeEntries([patches('packages/experimental/cua-bundle')])
const entries = profile.filter(entry => optional.some(row => row.name === entry.name))

it.each([
  ['darwin', true, 'darwin', '@deepseek-ai/dsh-cua-macos'],
  ['win32', true, 'win32', '@deepseek-ai/dsh-cua-windows'],
  ['linux', true, 'linux', null],
  ['darwin', false, 'darwin', null],
  ['win32', false, 'win32', null],
  ['darwin', true, '', null],
  ['win32', true, '', null],
] as const)('selects Hua providers on %s with desktop IPC %s and helper %s', (platform, connected, helper, selected) => {
  const process = { platform, connected, ppid: 14, env: { DSH_CUA_PARENT_PID: '14', HUA_CUA_PLATFORM: helper } }
  const enabled = entries.filter((entry) => {
    const disabled: unknown = entry.disabled
    if (!disabled || typeof disabled !== 'object' || !('__jsExpr' in disabled)) throw new Error('Missing desktop gate')
    return !evaluate({ process }, String(disabled.__jsExpr))
  })
  expect(enabled.map(row => row.name)).toEqual(selected ? ['@deepseek-ai/dsh-computer-use', selected, '@deepseek-ai/dsh-cua'] : [])
  if (selected) {
    expect(profile.find(row => row.id === 'plugin-manager')?.config).toMatchObject({ listOfficialBundlesByDefault: false })
    // The Plugins page offers a hidden bundle when any of its declared row IDs is running.
    const liveIds = new Set(enabled.map(row => row.id))
    expect(optional.filter(row => liveIds.has(row.id))).toEqual([])
    expect(enabled.at(-1)).toMatchObject({ id: 'hua-ui-cua', config: { desktopSettings: true } })
  }
})
