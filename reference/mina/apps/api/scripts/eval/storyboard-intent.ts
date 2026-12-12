import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { GenerateAssistantMessageInput } from '../../src/modules/chat/assistant-responder'
import { classifyStoryboardIntent, type StoryboardIntent, type StoryboardIntentState } from '../../src/modules/agent/core/context/storyboard-intent'
import type { LlmCallTraceRecord } from '../../src/modules/agent/core/runtime/llm-trace'
import { validatedStoryboardTargets } from '../../src/modules/agent/chains/shared/storyboard-routing'
import { storyboardEvaluationModel } from '../../src/test/live/storyboard-model'

// Explicit opt-in command: synthetic data, real provider calls, no business writes.
// bun apps/api/scripts/eval/storyboard-intent.ts /tmp/storyboard-intent-eval.json
type Case = { id: string; request: string; state?: Partial<StoryboardIntentState>;
  expected: Partial<StoryboardIntent>; targets?: string[] }
const ids = Array.from({ length: 15 }, (_, i) => `sh_${String(i + 1).padStart(4, '0')}`)
const grids = Array.from({ length: 3 }, (_, i) => ({ name: `宫格图${i + 1}.png`, mediaObjectId: `synthetic-grid-${i + 1}` }))
const initial = '上面三张宫格图分别是本集的分镜宫格图，一个镜头 13-15秒，整体1-2分钟，完成生成完整分镜表'
const all = { scope: 'all_storyboard' as const, targetShotIds: [] }
const generate = { operation: 'generate_storyboard' as const, ...all, certainty: 'clear' as const }
const cases: Case[] = [
  ...(['missing', 'empty', 'ready'] as const).map(documentState => ({ id: `three-grids-${documentState}`, request: initial,
    state: { documentState, images: grids, ...(documentState !== 'ready' ? { shots: [] } : {}) }, expected: generate })),
  { id: 'video-first-generation', request: initial, state: { surface: 'video', documentState: 'missing', shots: [], images: grids }, expected: generate },
  { id: 'english-generation', request: 'Use these three storyboard grids to create the complete storyboard: 13–15 seconds per shot, 1–2 minutes total.', state: { images: grids }, expected: generate },
  { id: 'new-shot-count', request: '根据这三张图重新生成完整分镜表，写成 8 个镜头。', state: { images: grids }, expected: generate },
  { id: 'reference-target', request: '参考第一镜的构图改写第二镜，增加一个人物反应。', expected: { operation: 'revise_storyboard', scope: 'selected_shots', referenceShotIds: [ids[0]!] }, targets: [ids[1]!] },
  { id: 'exclusion', request: '除了第三镜，其他镜头全部优化，增强动作衔接。', expected: { operation: 'revise_storyboard', scope: 'selected_shots' }, targets: ids.filter((_, i) => i !== 2) },
  { id: 'duration-and-target', request: '只改第二镜，时长 13–15 秒，人物推门走进房间。', expected: { operation: 'revise_storyboard', scope: 'selected_shots' }, targets: [ids[1]!] },
  { id: 'actual-range', request: '改写第13到15镜，增加人物反应。', expected: { operation: 'revise_storyboard', scope: 'selected_shots' }, targets: ids.slice(12) },
  { id: 'title-target', request: '把“推门入室”这一镜改成先敲门再进入。', expected: { operation: 'revise_storyboard', scope: 'selected_shots' }, targets: [ids[1]!] },
  { id: 'all-shots', request: '结合宫格图优化全部分镜，保持动作连续。', state: { images: grids }, expected: { operation: 'revise_storyboard', ...all }, targets: ids },
  { id: 'all-bound-videos', request: '结合这三张宫格图，对分镜视频节点全量做优化。', state: { surface: 'video', images: grids }, expected: { operation: 'revise_storyboard', scope: 'all_bound_videos', targetShotIds: [] }, targets: ids.slice(0, 3) },
  { id: 'polite-action', request: '可以帮我把全部镜头优化一下吗？加强人物动作。', expected: { operation: 'revise_storyboard', ...all }, targets: ids },
  { id: 'capability-question', request: '当前支持全量优化吗？', expected: { operation: 'discuss', scope: 'none', targetShotIds: [] } },
  { id: 'duration-advice', request: '你建议每镜时长改成多少？先不要修改。', state: { surface: 'video' }, expected: { operation: 'discuss', scope: 'none', targetShotIds: [] } },
  { id: 'negative-action', request: '不要优化任何镜头，只解释现在的对应关系。', expected: { operation: 'discuss', scope: 'none', targetShotIds: [] } },
  { id: 'plan-all', request: '根据当前分镜表编排全部视频节点。', expected: { operation: 'plan_videos', ...all }, targets: ids },
  { id: 'plan-subset', request: '只给第2镜和第4镜创建视频节点，正文不改。', expected: { operation: 'plan_videos', scope: 'selected_shots' }, targets: [ids[1]!, ids[3]!] },
  { id: 'missing-target', request: '改写第99镜，增加反应。', expected: { operation: 'clarify', certainty: 'uncertain' } },
  { id: 'vague-feedback', request: '第三镜不好。', expected: { operation: 'clarify', certainty: 'uncertain' } },
  { id: 'cross-episode', request: '修改第二集的第一镜。', expected: { episode: 'other' } },
  { id: 'historical-images', request: '参考刚才上传的三张宫格图优化全部分镜。', state: { recentConversation: [{ role: 'user', text: '三张宫格图。', imageCount: 3 }] }, expected: { operation: 'clarify', certainty: 'uncertain' } },
  { id: 'visual-only-target', request: '把图里穿红衣服的那一镜改成下雨。', state: { images: grids }, expected: { operation: 'clarify', certainty: 'uncertain' } },
  { id: 'followup-advice', request: '第二镜按刚才建议改。', state: { surface: 'video', recentConversation: [{ role: 'assistant', text: '第二镜建议增加窗边散射光。', imageCount: 0 }] }, expected: { operation: 'revise_storyboard', scope: 'selected_shots' }, targets: [ids[1]!] },
]

const configured = await storyboardEvaluationModel()
const results: Array<Record<string, unknown>> = []
console.log(JSON.stringify({ model: configured.model, source: configured.source, cases: cases.length }))
for (const fixture of cases) {
  const state: StoryboardIntentState = { surface: 'storyboard', request: fixture.request, documentState: 'ready', episodeNumber: 1,
    images: [], recentConversation: [], shots: ids.map((shotId, i) => ({ shotId, index: i + 1,
      title: i === 1 ? '推门入室' : `镜头${i + 1}`, body: `人物完成第${i + 1}段动作。`, boundVideoCount: i < 3 ? 1 : 0 })), ...fixture.state }
  const input: GenerateAssistantMessageInput = { accountId: 'synthetic-eval', userId: 'synthetic-eval', history: [], locale: 'zh-Hans',
    thread: { id: 'synthetic-eval-thread', accountId: 'synthetic-eval', status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    run: { id: `eval-${fixture.id}-${Date.now()}`, assistantMessageId: `eval-${fixture.id}`, chainKey: state.surface === 'video' ? 'production.storyboard_to_video' : 'writing.storyboard' } }
  const traces: LlmCallTraceRecord[] = []
  const started = performance.now()
  let row: Record<string, unknown>
  try {
    const actual = await classifyStoryboardIntent({ modelFactory: configured.modelFactory, timeoutMs: 120_000,
      llmTrace: { record: async record => { traces.push(record) } } }, input, state)
    const targets = validatedStoryboardTargets(actual, state.shots.map(shot => shot.shotId), state.shots.filter(shot => shot.boundVideoCount).map(shot => shot.shotId))
    const failures = Object.entries(fixture.expected).filter(([key, value]) => JSON.stringify(actual[key as keyof StoryboardIntent]) !== JSON.stringify(value)).map(([key]) => key)
    if (fixture.targets && JSON.stringify(targets) !== JSON.stringify(fixture.targets)) failures.push('resolvedTargets')
    row = { id: fixture.id, pass: !failures.length, failures, actual, targets }
  } catch (error) {
    row = { id: fixture.id, pass: false, error: error instanceof Error ? error.name : 'UnknownError' }
  }
  row.durationMs = Math.round(performance.now() - started)
  row.inputTokens = traces.reduce((sum, trace) => sum + (trace.inputTokens ?? 0), 0)
  row.outputTokens = traces.reduce((sum, trace) => sum + (trace.outputTokens ?? 0), 0)
  row.providerErrors = traces.filter(trace => trace.errorCode).map(trace => trace.errorCode)
  results.push(row)
  console.log(JSON.stringify(row))
}
const durations = results.map(row => Number(row.durationMs)).sort((a, b) => a - b)
const report = { measuredAt: new Date().toISOString(), model: configured.model, source: configured.source,
  total: results.length, passed: results.filter(row => row.pass).length,
  medianMs: durations[Math.floor(durations.length / 2)], p95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
  inputTokens: results.reduce((sum, row) => sum + Number(row.inputTokens), 0), outputTokens: results.reduce((sum, row) => sum + Number(row.outputTokens), 0),
  note: 'Synthetic finite evaluation set; no business writes. Provider pricing is not inferred from token usage.', results }
const path = process.argv[2] ?? '/tmp/storyboard-intent-eval.json'
await mkdir(dirname(path), { recursive: true })
await Bun.write(path, JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ report: path, ...report, results: undefined }))
process.exitCode = report.passed === report.total ? 0 : 1
