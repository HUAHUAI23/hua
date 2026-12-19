import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { missingRuntimeFiles } from './hua-runtime-package-files.ts'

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

  it('covers the tool-chains package runtime entries', () => {
    const packagePath = resolve(import.meta.dirname, '../hua/packages/agent/tool-chains/package.json')
    const toolChains = JSON.parse(readFileSync(packagePath, 'utf8')) as typeof manifest & { files: string[] }
    expect(missingRuntimeFiles(toolChains)).toEqual([])
  })
})
