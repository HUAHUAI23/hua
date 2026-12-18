import { describe, expect, it } from 'vitest'
import { missingRuntimeFiles, verifyRuntimePackageFiles } from '../hua/scripts/check-runtime-package-files.ts'

const manifest = {
  name: '@hua/example',
  exports: {
    '.': { types: './lib/types/index.d.ts', default: './lib/index.js' },
  },
}

describe('Hua runtime package files verification', () => {
  it('requires files to cover every lib export', () => {
    expect(missingRuntimeFiles(manifest)).toEqual(['lib/index.js', 'lib/types/index.d.ts'])
    expect(missingRuntimeFiles({
      ...manifest,
      files: ['lib/**/*.js', 'lib/**/*.d.ts'],
    })).toEqual([])
  })

  it('honors explicit file exclusions and main entries', () => {
    expect(missingRuntimeFiles({
      main: './lib/index.js',
      exports: manifest.exports,
      files: ['lib', '!lib/index.js'],
    })).toEqual(['lib/index.js'])
  })

  it('checks all Hua package manifests', () => {
    expect(() => verifyRuntimePackageFiles(new URL('..', import.meta.url).pathname)).not.toThrow()
  })
})
