import { freeCreationModules } from './free-creation-modules'
import { shortDramaSkeleton as blankFreeCreationStages, defaultMethodStages as freeCreationStages } from './free-creation'
import { validateResolvedPlaybook } from '../capability/playbook-resolution'
import { describe,expect,test } from 'bun:test'
import { copyFile,cp,mkdir,mkdtemp,rm,symlink,readFile,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'

import { compileScriptMethod } from './compile'

const runCompiler = async (root: string, pack: string) => {
  const child = Bun.spawn([process.execPath, join(pack, 'compile.ts'), '--check'], { cwd: root, stderr: 'pipe', stdout: 'pipe' })
  const [code, stderr, stdout] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()])
  return { code, stderr, stdout }
}

describe('authored method pack compiler', () => {
  test('compiles all standalone sources reproducibly without either temp upload directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mina-method-pack-'))
    const pack = join(root, 'apps/api/src/modules/screenwriting/method-pack')
    await mkdir(pack, { recursive: true })
    try {
      for (const file of ['authored-zh.generated.ts', 'compile.ts', 'source-manifest.ts', 'adapt-reference.ts']) {
        await copyFile(resolve(import.meta.dir, file), join(pack, file))
      }
      await cp(resolve(import.meta.dir, 'sources'), join(pack, 'sources'), { recursive: true })
      await symlink(resolve(import.meta.dir, '../../../../node_modules'), join(root, 'node_modules'), 'dir')
      const valid = await runCompiler(root, pack)
      expect(valid.code, valid.stderr).toBe(0)
      expect(valid.stderr).toBe('')
      expect(valid.stdout).toContain('41 full standalone modules')
      const manifestPath = join(pack, 'sources/zh-Hans/2026-09-05/manifest.json')
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
      delete manifest.modules.M41
      await writeFile(manifestPath, JSON.stringify(manifest))
      const incomplete = await runCompiler(root, pack)
      expect(incomplete.code).not.toBe(0)
      expect(incomplete.stderr).toContain('exactly M01–M41')
    } finally { await rm(root, { force: true, recursive: true }) }
    expect(await compileScriptMethod()).toBe(await readFile(resolve(import.meta.dir, 'authored-zh.generated.ts'), 'utf8'))
  })
  test('retains original reference depth without injecting runtime marker protocols', async () => {
    const modules = freeCreationModules('zh-Hans')
    for (const module of modules) {
      expect(module.body).not.toContain('Unrecognized key')
      expect(module.body).toContain('<method_reference>')
      expect(module.body).not.toContain('求不建议')
      expect(module.body).not.toContain('不建议不')
      expect(module.body).not.toContain('输入协议')
      expect(module.body).not.toContain('输出协议')
      // Platform rules for method references live once in the system protocol, not in every module.
      expect(module.body).not.toContain('每步有独立文本')
      expect(module.body).not.toContain('【本次使用方式】')
      expect(module.version).toBe(6)
      expect(module.body.length).toBeGreaterThan(300)
      expect(module).not.toHaveProperty('validators')
      for (const field of ['kind', 'purpose', 'reads', 'redlines', 'modelTier']) expect(module).not.toHaveProperty(field)
    }
    expect(modules.find(module => module.key === 'M34')!.body).toContain('嵌套循环模式')
    expect(modules.find(module => module.key === 'M41')!.body).toContain('连续散文')
    for (const locale of ['zh-Hans', 'en'] as const) {
      const adapted = freeCreationModules(locale)
      expect(adapted.find(module => module.key === 'M03')!.name).not.toContain('validator')
      expect(adapted.find(module => module.key === 'M15')!.name).not.toMatch(/拦截器|校验器/)
    }
  })
  test('ships 23 independent steps natively with one final result per stage in both locales', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const stages = freeCreationStages(locale)
      expect(stages.flatMap(stage => stage.steps)).toHaveLength(23)
      expect(validateResolvedPlaybook({ stages, modules: freeCreationModules(locale) })).toEqual([])
      for (const stage of [...stages, ...blankFreeCreationStages(locale)]) {
        expect(stage.deliverable).toHaveLength(1)
        for (const step of stage.steps) {
          expect(step.id).toBe(`step_${stage.stage}_${step.no}`)
          expect(step.context).toEqual({ includeInitialInput: true })
          expect(step.writes).toHaveLength(1)
          expect(step.writes[0]?.ownerStepId).toBe(step.id)
          expect(step.writes[0]?.docType).toBe(step === stage.steps.at(-1) ? stage.deliverable[0]!.docType : 'step_result')
        }
      }
    }
  })
})
