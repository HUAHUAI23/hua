// 正式方法来源按清单逐项核对，禁止缺全文时静默退回阶段摘要。
import { createHash } from 'node:crypto'
import { readFile,realpath } from 'node:fs/promises'
import { isAbsolute,relative,resolve,sep } from 'node:path'

import { z } from 'zod'

const EntrySchema = z.strictObject({
  path: z.string().min(1), bytes: z.number().int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sourceCompleteness: z.literal('full'),
})
export const ScriptMethodSourceManifestSchema = z.strictObject({
  format: z.literal('mina.script-method-source.v1'), locale: z.literal('zh-Hans'), version: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  modules: z.record(z.string().regex(/^M\d{2}$/), EntrySchema),
  stages: z.record(z.string().regex(/^[1-4]$/), EntrySchema), extras: z.array(EntrySchema),
}).superRefine((manifest, ctx) => {
  const expected = Array.from({ length: 41 }, (_, index) => `M${String(index + 1).padStart(2, '0')}`)
  if (Object.keys(manifest.modules).sort().join(',') !== expected.join(',')) ctx.addIssue({ code: 'custom', message: 'Full method source must contain exactly M01–M41.' })
  if (Object.keys(manifest.stages).sort().join(',') !== '1,2,3,4') ctx.addIssue({ code: 'custom', message: 'Full method source must contain all four stages.' })
  const paths = [...Object.values(manifest.modules), ...Object.values(manifest.stages), ...manifest.extras].map((entry) => entry.path)
  if (new Set(paths).size !== paths.length) ctx.addIssue({ code: 'custom', message: 'A source file cannot be assigned twice.' })
})
export const validateMethodSourceBytes = (entry: z.infer<typeof EntrySchema>, raw: Buffer): string => {
  if (raw.byteLength !== entry.bytes || createHash('sha256').update(raw).digest('hex') !== entry.sha256) throw new Error(`Method source integrity mismatch: ${entry.path}`)
  const body = raw.toString('utf8').replace(/\r\n/g, '\n').trim()
  if (!body) throw new Error(`Empty method source: ${entry.path}`)
  return body
}
export const loadScriptMethodSource = async (directory = resolve(import.meta.dir, 'sources/zh-Hans/2026-09-05')) => {
  const root = await realpath(directory)
  const manifest = ScriptMethodSourceManifestSchema.parse(JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8')))
  const read = async (entry: z.infer<typeof EntrySchema>) => {
    if (isAbsolute(entry.path)) throw new Error('Method source path must be relative.')
    const path = await realpath(resolve(root, entry.path))
    const local = relative(root, path)
    if (local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) throw new Error('Method source path escapes its version directory.')
    return validateMethodSourceBytes(entry, await readFile(path))
  }
  const modules: Record<string, string> = {}, stages: Record<string, string> = {}
  for (const [id, entry] of Object.entries(manifest.modules)) modules[id] = await read(entry)
  for (const [id, entry] of Object.entries(manifest.stages)) stages[id] = await read(entry)
  for (const entry of manifest.extras) await read(entry)
  return { manifest, modules, stages }
}
