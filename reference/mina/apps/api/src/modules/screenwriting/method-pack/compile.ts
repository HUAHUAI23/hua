import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { loadScriptMethodSource } from './source-manifest'
import { adaptBuiltinReference, freeScreenplayPresentation } from './adapt-reference'

const outputPath = resolve(import.meta.dir, 'authored-zh.generated.ts')
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

export const compileScriptMethod = async () => {
  const source = await loadScriptMethodSource()
  const manifest: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(source.modules).sort(([left], [right]) => left < right ? -1 : 1)) {
    const entry = source.manifest.modules[key]!
    manifest[key] = {
      bytes: Buffer.byteLength(raw), sha256: sha256(raw), source: 'standalone',
      sourcePath: entry.path, sourceSha256: entry.sha256, sourceBytes: entry.bytes,
    }
  }
  // 只在编译内置资料时读取编排；用户提示词不会被标题或字符规则解析。
  const steps = Object.fromEntries(Object.entries(source.stages).map(([key, body]) => {
    const entries = [...body.matchAll(/^第 (\d+) 步：(.+)（激活 (M\d+(?:, M\d+)*)）$/gm)]
      .map(match => ({ no: Number(match[1]), title: match[2]!, modules: match[3]!.split(', ') }))
    if (entries.length !== (key === '1' ? 5 : 6) || entries.some((entry, index) => entry.no !== index + 1)) throw new Error(`Invalid authored workflow: ${key}`)
    return [key, entries]
  }))
  const banner = `// Generated from method-pack/sources/zh-Hans/${source.manifest.version}; full standalone sources. Do not edit by hand.\n`
  const references = Object.fromEntries(Object.entries(source.modules).map(([key, body]) => [key,
    key === 'M41' ? freeScreenplayPresentation : adaptBuiltinReference(body)]))
  return `${banner}export const authoredZhMethodVersion = ${JSON.stringify(source.manifest.version)} as const\n\n`
    + `export const authoredExecutionVersion = 'isolated-steps.1' as const\n\n`
    + `export const authoredZhOriginalModules = ${JSON.stringify(source.modules, null, 2)} as const\n\n`
    + `export const authoredZhStepReferences = ${JSON.stringify(references, null, 2)} as const\n\n`
    + `export const authoredZhStageSteps = ${JSON.stringify(steps, null, 2)} as const\n\n`
    + `export const authoredZhSourceManifest = ${JSON.stringify(manifest, null, 2)} as const\n`
}

if (import.meta.main) {
  const output = await compileScriptMethod()
  if (process.argv.includes('--check')) {
    const existing = await readFile(outputPath, 'utf8').catch(() => '')
    if (existing !== output) throw new Error('Authored Chinese method pack is stale. Run script-method:compile.')
    console.info('Verified 41 full standalone modules and four stage instructions against the committed source manifest.')
  } else {
    await Bun.write(outputPath, output)
    console.info(`Compiled 41 full standalone modules -> ${outputPath}`)
  }
}
