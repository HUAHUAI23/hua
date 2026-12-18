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

it('routes seven chains to versioned instructions and stops at the requested deliverable', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SkillRegistry)
  const scope = {}
  await createScope(ctx, scope).ctx.plugin(skills)
  for (const [name, trigger, chains, evidence] of [
    ['director-brief', '剧本', ['screenplay'], '剧本版本'],
    ['director-look', '风格', ['style', 'assets_extract'], '@ref'],
    ['director-board', '分镜', ['storyboard', 'shots_compile'], 'PlanGraph'],
    ['director-finish', '看片', ['watch', 'review'], '成片媒体引用'],
  ] as const) {
    const guide = await ctx.skills.get(name, { scope })
    expect(guide?.description).toContain(trigger)
    expect(guide?.metadata).toEqual({ version: `${name}/v1` })
    expect(guide?.content).toContain(`# ${name}/v1`)
    for (const chain of chains) expect(guide?.content).toContain(chain)
    expect(guide?.content).toContain(evidence)
    expect(guide?.content).toContain('交接示例')
    if (name === 'director-board') {
      expect(guide?.content).toContain('已有有效分镜时直接核对其版本，跳过重写')
      expect(guide?.content).toContain('只要分镜时交付并停止，不编译或生成')
    }
  }
})
