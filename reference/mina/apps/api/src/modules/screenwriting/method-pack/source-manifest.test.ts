import { describe,expect,test } from 'bun:test'

import { loadScriptMethodSource,ScriptMethodSourceManifestSchema,validateMethodSourceBytes } from './source-manifest'

describe('versioned full method sources', () => {
  test('loads all 41 independent originals including space-named screenplay modules', async () => {
    const source = await loadScriptMethodSource()
    expect(Object.keys(source.modules)).toHaveLength(41)
    expect(Object.keys(source.stages)).toHaveLength(4)
    expect(source.manifest.modules.M34?.path).toContain('M34 ')
    expect(source.modules.M34).toContain('嵌套循环模式')
    expect(source.modules.M34).toContain('主客易位模式')
    expect(source.modules.M34).toContain('音符重组模式')
    expect(source.modules.M34).toContain('假终止模式')
    expect(source.modules.M30).toContain('输入')
    expect(source.modules.M41).toContain('零元数据')
  })
  test('rejects missing files in the manifest and tampered source bytes', async () => {
    const source = await loadScriptMethodSource()
    const { M41: _missing, ...modules } = source.manifest.modules
    expect(ScriptMethodSourceManifestSchema.safeParse({ ...source.manifest, modules }).success).toBe(false)
    expect(() => validateMethodSourceBytes(source.manifest.modules.M41!, Buffer.from('summary'))).toThrow('integrity mismatch')
  })
})
