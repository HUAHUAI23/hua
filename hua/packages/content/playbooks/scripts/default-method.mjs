/** 从仓库固定的 mina 版本生成独立步骤方法。只有生成与校验读取 reference。 */
import { readFile, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { strict as assert } from 'node:assert'

const mina = new URL('../../../../../reference/mina/', import.meta.url)
const pack = new URL('apps/api/src/modules/screenwriting/method-pack/', mina)
const artifacts = new URL('packages/contracts/src/modules/screenwriting/step-artifacts.ts', mina)
const output = new URL('../src/default-method.generated.ts', import.meta.url)

// 在独立生成进程中解析 mina 的 Bun 路径和契约别名，不加载服务端应用。
registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(pack.href)) {
      if (name === '@mina/contracts/modules/screenwriting') return next(artifacts.href)
      if (name.startsWith('./')) return next(name + '.ts', context)
      if (name === 'zod') return next(import.meta.resolve('zod'))
    }
    return next(name, context)
  },
  load(url, context, next) {
    const result = next(url, context)
    if (url.startsWith(pack.href)) return { ...result, source: result.source.toString().replaceAll('import.meta.dir,', 'import.meta.dirname,') }
    return result
  },
})

const { compileScriptMethod } = await import(new URL('compile.ts', pack))
const compiled = await compileScriptMethod()
if (compiled !== await readFile(new URL('authored-zh.generated.ts', pack), 'utf8')) throw new Error('mina 方法包与来源清单不一致')
const { defaultMethodStages } = await import(new URL('free-creation.ts', pack))
const { freeCreationModules } = await import(new URL('free-creation-modules.ts', pack))
const { scriptTimelineSources } = await import(artifacts)

function method(language) {
  const stages = defaultMethodStages(language)
  assert.deepEqual(stages.map(stage => stage.steps.length), [5, 6, 6, 6])
  const modules = freeCreationModules(language).map(({ key, name, body, activateWhen, isEnabled, version }) =>
    ({ key, name, body, activateWhen, isEnabled, version }))
  assert.deepEqual(modules.map(item => item.key).sort(), Array.from({ length: 41 }, (_, i) => 'M' + String(i + 1).padStart(2, '0')))
  const stageId = n => 'stage_' + n
  const final = n => stages.find(item => item.stage === n).steps.at(-1).id
  function reference(source) {
    const id = stageId(source.stage)
    if (source.episodes?.before) return { kind: 'continuity', stageId: id, count: source.episodes.before }
    if (source.episodes?.after) return { kind: 'follows_delivery', stageId: id, after: source.episodes.after }
    return { kind: 'step', stageId: id, stepId: source.stepId ?? final(source.stage) }
  }
  return {
    name: language === 'en' ? 'Short drama' : '短剧创作', language, formatVersion: 2, modules,
    stages: stages.map(stage => ({
      id: stageId(stage.stage), title: stage.title, instruction: stage.instruction,
      openingMessage: stage.openingMessage, deliverable: stage.deliverable[0].title,
      episodic: stage.episodic && {
        ...stage.episodic, resumeStep: stage.steps[stage.episodic.resumeStep - 1].id,
        follows: stage.episodic.follows && stageId(stage.episodic.follows),
      },
      steps: stage.steps.map(step => ({
        id: step.id, title: step.title, instruction: step.instruction, scope: stage.episodic ? 'episode' : 'series',
        modules: step.modules, mayActivate: step.mayActivate, checkpoint: step.checkpoint,
        context: [...(step.context.includeInitialInput ? [{ kind: 'source' }] : []),
          ...scriptTimelineSources(stages, stage, step).map(reference),
          ...(stage.episodic?.continuity ? [{ kind: 'continuity', stageId: stageId(stage.stage), count: stage.episodic.continuity }] : [])],
      })),
    })),
    delivery: { stageId: stageId(4), stepId: final(4) },
  }
}

const data = JSON.stringify({ 'zh-Hans': method('zh-Hans'), en: method('en') }, null, 2)
  .replace(/^([ ]+"(?:id|stageId|stepId|resumeStep|follows)": )("(stage|step)_[0-9_]+")(,?)$/gm,
    (_, key, id, kind, comma) => key + (kind === "stage" ? "brandString<StageId>" : "brandString<StepId>") + "(" + id + ")" + comma)
const source = `/** 由 scripts/default-method.mjs 从 mina 的 isolated-steps.1 生成。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MethodDefinition, StageId, StepId } from './types.ts'

const methods: Record<MethodDefinition['language'], MethodDefinition> = ${data}

/**
 * @param language - 内置方法的写作语言。
 * @returns 包含完整模块与步骤参考的独立副本。
 */
export function defaultMethod(language: MethodDefinition['language']): MethodDefinition {
  return structuredClone(methods[language])
}
`
if (process.argv.includes('--check')) {
  if (source !== await readFile(output, 'utf8')) throw new Error('请重新生成默认方法')
} else await writeFile(output, source)
