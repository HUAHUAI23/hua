import { describe, expect, it } from 'vitest'
import { assertHuaProfileReady, formatProfileStartupDiagnostic } from '../../desktop-host/src/hua-profile.ts'

describe('Desktop Hua profile loading', () => {
  it('classifies a skipped Hua application bundle for localized recovery', () => {
    expect(() => { assertHuaProfileReady({
      name: 'hua', skippedBundles: [{ packageName: '@hua/hua-base', reason: 'bundle package is missing' }],
    }) }).toThrow('HUA_PROFILE_BUNDLE_UNAVAILABLE: @hua/hua-base: bundle package is missing')
  })

  it('keeps non-Hua profile bundle policy unchanged', () => {
    expect(() => { assertHuaProfileReady({
      name: 'desktop', skippedBundles: [{ packageName: '@hua/hua-base', reason: 'unexpected profile bundle' }],
    }) }).not.toThrow()
  })

  it('accepts a Hua profile with its application bundle loaded', () => {
    expect(() => { assertHuaProfileReady({ name: 'hua', skippedBundles: [] }) }).not.toThrow()
  })

  it('formats profile, resolved bundle layers, and skipped bundles for Host startup diagnostics', () => {
    const output = formatProfileStartupDiagnostic({
      name: 'hua',
      dir: '/tmp/home/profiles/hua',
      layers: [
        { packageName: '@deepseek-ai/dsh-base', packageDir: '/app/dsh/node_modules/@deepseek-ai/dsh-base' },
        { packageName: '@hua/hua-base', packageDir: '/app/dsh/node_modules/@hua/hua-base' },
      ],
      skippedBundles: [],
    }, '/app/dsh/node_modules/@deepseek-ai/dsh/package.json')
    expect(output).toContain('profile=hua dir=/tmp/home/profiles/hua')
    expect(output).toContain('@hua/hua-base=>/app/dsh/node_modules/@hua/hua-base')
    expect(output).toContain('skippedBundles=[]')
  })
})
