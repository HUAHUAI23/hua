import { readFile } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { expect, it, onTestFinished } from 'vitest'
import * as skills from '../src/index.ts'

it('refuses a global mount and releases cached guides with the preset', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SkillRegistry)
  expect(() => {
    skills.apply(ctx)
  }).toThrow('preset scope')
  const scope = {}
  const preset = createScope(ctx, scope)
  await preset.ctx.plugin(skills)
  expect(await ctx.skills.list()).toEqual([])
  expect(await ctx.skills.get('director-board', { scope: {} })).toBeUndefined()
  const catalog = await ctx.skills.list({ scope })
  expect(catalog.map(row => row.name)).toEqual(['director-board', 'director-brief', 'director-finish', 'director-look'])
  for (const summary of catalog) {
    expect(summary).not.toHaveProperty('content')
    expect(summary.invocation).toEqual({ modelInvocable: true, userInvocable: false })
  }
  expect(await ctx.skills.get('director-board', { scope })).toBeDefined()
  await preset.dispose()
  expect(await ctx.skills.list({ scope })).toEqual([])
  expect(await ctx.skills.get('director-board', { scope })).toBeUndefined()
})

async function directorGuides() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SkillRegistry)
  const scope = {}
  await createScope(ctx, scope).ctx.plugin(skills)
  return (name: string) => ctx.skills.get(name, { scope })
}

it('routes seven chains to versioned instructions and stops at the requested deliverable', async () => {
  const get = await directorGuides()
  for (const [name, revision, trigger, chains, evidence] of [
    ['director-brief', 2, '剧本', ['screenplay'], '剧本版本'],
    ['director-look', 1, '风格', ['style', 'assets_extract'], '@ref'],
    ['director-board', 1, '分镜', ['storyboard', 'shots_compile'], 'PlanGraph'],
    ['director-finish', 1, '看片', ['watch', 'review'], '成片媒体引用'],
  ] as const) {
    const guide = await get(name)
    expect(guide?.description).toContain(trigger)
    expect(guide?.metadata).toEqual({ version: `${name}/v${revision}` })
    expect(guide?.content).toContain(`# ${name}/v${revision}`)
    for (const chain of chains) expect(guide?.content).toContain(chain)
    expect(guide?.content).toContain(evidence)
    expect(guide?.content).toContain('交接示例')
    if (name === 'director-board') {
      expect(guide?.content).toContain('已有有效分镜时直接核对其版本，跳过重写')
      expect(guide?.content).toContain('只要分镜时交付并停止，不编译或生成')
    }
  }
})

it('hands an existing final script to look without a new screenplay run', async () => {
  const get = await directorGuides()
  const guide = await get('director-brief')
  const file = await readFile(new URL('../director-brief/SKILL.md', import.meta.url), 'utf8')
  expect(file.replaceAll('\r\n', '\n')).toBe(
    `---\nname: director-brief\ndescription: ${guide?.description}\n---\n\n${guide?.content.split('\n\n').slice(1).join('\n\n')}\n`,
  )
  const example = guide?.content.split('## 交接示例')[1]
  expect(example).toContain('只要剧本时，给出文档位置和版本后停止')
  expect(example).toContain('跳过 `screenplay`，交给 `director-look`')
  expect(example).toContain('《夜渡》（文档 D7，第 3 版），15 秒')
})
