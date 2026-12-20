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
    ['director-look', 2, '风格', ['style', 'assets_extract'], '@ref'],
    ['director-board', 2, '分镜', ['storyboard', 'shots_compile'], 'PlanGraph'],
    ['director-finish', 2, '看片', ['watch', 'review'], '成片媒体引用'],
  ] as const) {
    const guide = await get(name)
    expect(guide?.description).toContain(trigger)
    expect(guide?.metadata).toEqual({ version: `${name}/v${revision}` })
    expect(guide?.content).toContain(`# ${name}/v${revision}`)
    for (const chain of chains) expect(guide?.content).toContain(chain)
    expect(guide?.content).toContain(evidence)
    expect(guide?.content).toContain('交接示例')
  }
})

it.each(['director-brief', 'director-look', 'director-board', 'director-finish'])('publishes the packaged %s body with its catalog description', async (name) => {
  const get = await directorGuides()
  const guide = await get(name)
  const file = await readFile(new URL(`../${name}/SKILL.md`, import.meta.url), 'utf8')
  const [header, ...body] = file.replaceAll('\r\n', '\n').trim().split('\n\n')
  expect(header).toBe(`---\nname: ${name}\ndescription: ${guide?.description}\n---`)
  expect(guide?.content).toBe(`# ${name}/v2\n\n${body.join('\n\n')}`)
  expect(guide?.content).not.toMatch(/输出协议|systemProtocol|outputProtocol|```json/)
})

it('hands an existing final script to look without a new screenplay run', async () => {
  const get = await directorGuides()
  const guide = await get('director-brief')
  const example = guide?.content.split('## 交接示例')[1]
  expect(example).toContain('只要剧本时，给出文档位置和版本后停止')
  expect(example).toContain('跳过 `screenplay`，交给 `director-look`')
  expect(example).toContain('《夜渡》（文档 D7，第 3 版），15 秒')
})

it('pauses on conflicting styles and ambiguous identities before applying candidates', async () => {
  const get = await directorGuides()
  const guide = await get('director-look')
  const paragraphs = guide?.content.split('\n')
  const conflict = paragraphs?.find(line => line.includes('写实参考'))
  expect(conflict).toContain('等用户选择')
  const ambiguous = paragraphs?.find(line => line.includes('同名待确认'))
  expect(ambiguous).toContain('送信人 @char_lin 和船夫 @char_boat')
  expect(ambiguous).toContain('等待用户确认，不按名称合并或写入')
})

it('withholds compilation until the selected candidate has a verified binding', async () => {
  const get = await directorGuides()
  const guide = await get('director-look')
  const unbound = guide?.content.split('\n').find(line => line.includes('渡口只有候选编号'))
  expect(unbound).toContain('逐项确认')
  expect(unbound).toContain('核对回执与 `asset_read`')
  expect(unbound).toContain('不得交给 `shots_compile` 编译')
  const handoff = guide?.content.split('## 交接示例')[1]
  expect(handoff).toContain('D7 第 3 版')
  expect(handoff).toContain('S4 修订 2')
  expect(handoff).toContain('已确认并绑定送信人 @char_lin、渡口 @scene_ferry、信件 @prop_letter')
  expect(handoff).toContain('到分镜为止')
})

it('hands off a versioned storyboard with unique shots and a checked duration before compilation', async () => {
  const get = await directorGuides()
  const content = (await get('director-board'))?.content ?? ''
  const [board, preview] = content.split('## 选镜与预览')
  expect(board).toContain('已有有效分镜时直接核对其版本，跳过重写')
  expect(board).toContain('只要分镜时交付并停止，不编译或生成')
  expect(board).not.toContain('chain_compile')
  expect(preview).toContain('chain_compile')

  const example = content.split('\n').find(line => line.includes('《夜渡》')) ?? ''
  expect(example).toContain('分镜 B8 第 2 版，共 3 镜')
  const shots = [...example.matchAll(/(sh_[a-z0-9]+) (\d+) 秒/g)]
  expect(shots).toHaveLength(3)
  expect(new Set(shots.map(match => match[1])).size).toBe(3)
  expect(shots.reduce((total, match) => total + Number(match[2]), 0)).toBe(15)
  expect(example).toContain('合计 15 秒')
  expect(example).toContain('未编译、未插入、未生成')
})

it('keeps blocked or manually edited shots off the canvas until a new preview is confirmed', async () => {
  const get = await directorGuides()
  const content = (await get('director-board'))?.content ?? ''
  const [preview, insertion] = content.slice(content.indexOf('## 选镜与预览')).split('## 确认插入')
  expect(preview).toContain('`shotIds`')
  expect(preview).toContain('只要预览就停在这里')
  expect(preview).toContain('整份计划暂停插入')
  expect(preview).toContain('保留手改和已接受素材，不直接覆盖')
  expect(preview).toContain('只重编用户确认的范围，重新预览并再次请用户确认')
  expect(preview).not.toContain('chain_apply')
  expect(insertion).toContain('用户明确确认本次预览后，用计划的 `runId` 调用 `chain_apply`')
  expect(insertion).toContain('插入只写画布草稿，不自动运行流程或生成视频')
  expect(insertion).toContain('另有执行授权且费用审批通过后')
})
