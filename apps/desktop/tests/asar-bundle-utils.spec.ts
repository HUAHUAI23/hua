/** Verify disposable ASAR mutation removes @hua/hua-base without corrupting sibling files. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readAsar } from 'app-builder-lib/out/asar/asar.js'
import { expect, it, onTestFinished } from 'vitest'
import { removePackageFromAsar } from '../scripts/asar-bundle-utils.mjs'

const appBuilderRequire = createRequire(createRequire(import.meta.url).resolve('app-builder-lib'))
const asar = appBuilderRequire('@electron/asar') as {
  createPackage(src: string, dest: string): Promise<void>
}

it('removes @hua/hua-base from a disposable ASAR while keeping sibling runtime payloads readable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hua-asar-mutate-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const source = join(root, 'source')
  const archivePath = join(root, 'app.asar')
  mkdirSync(join(source, 'dsh', 'node_modules', '@hua', 'hua-base'), { recursive: true })
  mkdirSync(join(source, 'dsh', 'node_modules', '@hua', 'db', 'lib'), { recursive: true })
  writeFileSync(join(source, 'dsh', 'package.json'), JSON.stringify({ name: 'runtime', dependencies: { '@hua/hua-base': '0.1.0' } }))
  writeFileSync(join(source, 'dsh', 'node_modules', '@hua', 'hua-base', 'package.json'), JSON.stringify({ name: '@hua/hua-base' }))
  writeFileSync(join(source, 'dsh', 'node_modules', '@hua', 'db', 'lib', 'index.js'), 'export const ok = 42\n')
  await asar.createPackage(source, archivePath)

  const removed = await removePackageFromAsar(archivePath, '@hua/hua-base')
  expect(removed).toBe(1)

  const mutated = await readAsar(archivePath)
  expect(await mutated.readJson(join('dsh', 'package.json'))).toEqual({
    name: 'runtime',
    dependencies: { '@hua/hua-base': '0.1.0' },
  })
  expect((await mutated.readFile(join('dsh', 'node_modules', '@hua', 'db', 'lib', 'index.js'))).toString('utf8'))
    .toBe('export const ok = 42\n')
  await expect(mutated.readJson(join('dsh', 'node_modules', '@hua', 'hua-base', 'package.json'))).rejects.toThrow()
})

it('throws when the requested package is not present in the ASAR archive', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hua-asar-missing-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const source = join(root, 'source')
  const archivePath = join(root, 'app.asar')
  mkdirSync(join(source, 'dsh'), { recursive: true })
  writeFileSync(join(source, 'dsh', 'package.json'), '{"name":"runtime"}')
  await asar.createPackage(source, archivePath)

  await expect(removePackageFromAsar(archivePath, '@hua/hua-base')).rejects.toThrow('does not contain @hua/hua-base')
})
