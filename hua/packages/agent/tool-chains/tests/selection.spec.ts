/** 固定说法和旧版工具描述，离线比较相同的首选工具检索规则。 */
import { expect, it } from 'vitest'
import { catalog } from '../src/catalog.ts'

const before = [
  { name: 'chain_list', description: '列出当前可用的单链目录、所需输入和结果类别。只读免费。' },
  { name: 'chain_compile', description: '按已存分镜直接编译本地计划预览，免费，不写画布。需要模型补写时单独请求 chain_run 的 shots_compile 审批。' },
  { name: 'chain_run', description: '纯本地预览用 chain_compile。估算并经审批后在后台运行模型链（剧本、风格、资产抽取、分镜、编译计划、审阅或看片）。可能产生模型费用，仅在用户明确要求推进该阶段时调用；通过后返回 runId 供 chain_read 查询，勿自动重试。' },
  { name: 'chain_read', description: '查询当前作用域内链运行的状态、紧凑结果摘要、用量和诊断；传 itemKey、offset、limit 或 view="detail" 可分页读取长正文、资产列表、逐镜编译与审阅报告或看片观察。只读免费。' },
  { name: 'chain_apply', description: '将已成功链运行的候选结果应用到本地文档、风格档案、故事资产或当前画布。报告类链和工作台候选不可直接应用。本地写入免费草稿，不重新调用模型。' },
  { name: 'chain_cancel', description: '显式请求停止当前作用域内尚未完成的链运行。终态运行保持不变，已发生的用量仍计入。免费本地控制操作。' },
]

const requests = {
  write_script: ['帮我写剧本，讲两个老同学在雨夜重逢', '把这篇故事改编成三分钟的剧本', '根据创意写一版悬疑短剧本'],
  revise_script: ['修改已有剧本，结局留点悬念', '帮我润色对白，让哥哥说话更自然', '改写剧情，把相遇的地点换到码头'],
  set_style: ['设定画面风格，像旧胶片那样', '全片统一成水墨风格', '把现有风格档案改成暖色调'],
  extract_assets: ['把这段剧本里的角色和场景抽出来', '提取所有道具，别漏了那把伞', '从剧本抽取资产给我选'],
  write_storyboard: ['按这版剧本写分镜表', '把开场拆分成六个镜头', '写一版每个镜头都标明时长的分镜'],
  revise_storyboard: ['修改分镜表，删掉第二镜', '第三个镜头的时长缩到两秒', '给第三镜换个更暗的画面'],
  compile_shots: ['把分镜表放到画布上', '给选中的镜头建好视频节点', '把前两镜插入当前画布，先别生成'],
  watch_video: ['帮我看看这段视频里发生了什么', '观看视频的前三秒，描述一下动作', '检查视频素材里有没有闪烁'],
  review_shots: ['对照分镜表审阅镜头', '看看第二镜和计划有什么偏差', '按看片结果给每一镜提修改建议'],
} satisfies Record<typeof catalog[number]['name'], string[]>

// 只比较工具描述中的连续中文双字词，不用预期标签参与排序。并列或无匹配算未选中。
function first(text: string, tools: readonly { name: string; description: string }[]) {
  const pairs = new Set(Array.from(text.matchAll(/(?=([\p{Script=Han}]{2}))/gu), match => match[1]!))
  const ranked = tools.map(tool => ({
    name: tool.name, score: [...pairs].filter(pair => tool.description.includes(pair)).length,
  })).sort((a, b) => b.score - a.score)
  return ranked[0]?.score && ranked[0].score !== ranked[1]?.score ? ranked[0].name : undefined
}

it('九项能力的首选工具命中数不低于原目录', () => {
  const rows = Object.entries(requests).flatMap(([name, examples]) => examples.map(text => ({
    text, name, old: first(text, before), current: first(text, catalog),
  })))
  const old = rows.filter(row => row.old === (row.name === 'compile_shots' ? 'chain_compile' : 'chain_run')).length
  const current = rows.filter(row => row.current === row.name).length
  expect(current).toBeGreaterThanOrEqual(old)
  expect({ total: rows.length, old, current }).toEqual({ total: 27, old: 8, current: 23 })
})
