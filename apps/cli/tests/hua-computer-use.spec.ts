/** Desktop and browser share the Hua profile. Evaluate its shipped gates with each Host identity. */
import { fileURLToPath } from 'node:url'
import { evaluate } from '@deepseek-ai/cordis-plugin-loader'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'

const layers = ['packages/bundle/base', 'packages/bundle/web-app', 'hua/bundle/hua-base'].map(bundle =>
  loadOverlayPatches('hua', fileURLToPath(new URL(`../../../${bundle}/cordis.patch.yml`, import.meta.url))),
)
const entries = composeEntries(layers).filter(entry => entry.id?.startsWith('cua-') || entry.id === 'ui-cua')

it.each([
  ['darwin', true, 'darwin', 'cua-macos'],
  ['win32', true, 'win32', 'cua-windows'],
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
  expect(enabled.map(row => row.id)).toEqual(selected ? ['cua-provider-registry', selected, 'ui-cua'] : [])
  if (selected) expect(enabled.at(-1)?.config).toMatchObject({ desktopSettings: true })
})
