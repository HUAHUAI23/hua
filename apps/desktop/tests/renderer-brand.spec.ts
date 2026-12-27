/** Desktop artifact checks distinguish visible branding from internal module names. */
import { expect, it } from 'vitest'
import { inspectRendererAsset, rendererPackageName } from '../../../hua/scripts/renderer-brand.ts'
import { findBrandViolations } from '../../../hua/scripts/verify-brand.ts'

it.each(['darwin', 'win32'] as const)('checks the shared client and only the native provider packaged for %s', (platform) => {
  const mac = '@deepseek-ai/dsh-cua-macos'
  const windows = '@deepseek-ai/dsh-cua-windows'
  const client = '@deepseek-ai/dsh-cua'
  expect(rendererPackageName(mac, platform)).toBe(platform === 'darwin' ? mac : undefined)
  expect(rendererPackageName(windows, platform)).toBe(platform === 'win32' ? windows : undefined)
  expect(rendererPackageName(client, platform)).toBe(client)
})

it('retains only the declared license notice in the desktop identity sources', () => {
  expect(findBrandViolations()).toEqual([])
})

it.each([
  '<g id="tray-glyph" fill="url(#petal)">', '<path d="M20 1c4.2 3.9"/>',
  'title:"DSH 本地构建"', 'message:"无法登录 DeepSeek 账号"', 'error:"dsh"', 'title:"DsH"',
  'message:"\\u0044SH"', 'title:"深度求索"', 'icon:ui.FishLogo', 'children:BrandWordmark',
  '<path d="M22.9168 1.43018C22.6713"/>', 'url("running-whale.png")',
])('rejects upstream renderer text or icon %s', (value) => {
  expect(inspectRendererAsset('client.js', `/* fixture */\n${value}`)).toMatchObject([{ file: 'client.js', line: 2 }])
})

it('keeps package names, CSS properties and storage keys internal without ignoring adjoining copy', () => {
  const code = 'require("@deepseek-ai/dsh-client-locale");const key="dsh.workspace.view.v5",color="var(--dsh-label)"'
  expect(inspectRendererAsset('client.js', code)).toEqual([])
  expect(inspectRendererAsset('client.js', code + ';title="DSH"')).toHaveLength(1)
})
