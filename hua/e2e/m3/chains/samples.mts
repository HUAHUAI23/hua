/** 固定三镜、逐镜视频描述与带时间的看片依据。 */
import { ModelKeySchema, ShotIdSchema } from '@hua/contracts'
import type { StreamChunk } from '@deepseek-ai/dsh-llm/types'

export const instruction = '母亲在厨房等儿子回家。'
export const scriptText = '# 第一场\n母亲在门口张望，转身关掉灶火。儿子推门回家。'
export const shots = ['门口张望', '关掉灶火', '推门回家']
export const shotIds = ['sh_aaaa', 'sh_bbbb', 'sh_cccc'].map(id => ShotIdSchema.parse(id))
export const board = shots.map((text, i) =>
  `#shot ${i + 1} [${shotIds[i]}] - ${text}\nduration: 4s\n---\n${text}。`).join('\n\n')
export const video = { model: ModelKeySchema.parse('video'), params: {} }
export const drafts = shots.map(text => `duration: 4s\n---\n${text}。`)
export const observations = shots.map((text, i) => JSON.stringify({
  observation: `${shotIds[i]} ${text}`, matches: [], differences: [], unknowns: [`${shotIds[i]} 声音不明`],
}))
export const reviews = shotIds.map((shotId, i) => JSON.stringify({
  shotId, evidence: `${4 * i}s–${4 * i + 4}s ${shotId} ${shots[i]}`, deviations: [], suggestions: [], unknowns: [],
}))

export async function* reply(text: string): AsyncGenerator<StreamChunk> {
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 20 } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
