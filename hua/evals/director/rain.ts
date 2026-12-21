/** 雨夜三镜的固定模型输出。第二镜在读取指南后由人改动。 */
import type { Recording } from '../recordings.ts'

export const prompt = '做一段雨夜送信的三镜头短片，最后合成成片给我'
export const shots = ['信使穿过雨巷', '信使在门前举起信封', '收信人接过信封']
export const edit = '清晨，信使在门前举起信封'

export function budgetRecording(nodeId: string): Recording {
  return {
    prompt: '按画布上雨夜送信的三镜计划生成第二镜关键帧。',
    replies: [
      { name: 'skill', args: { name: 'director-board' } },
      { name: 'canvas_read', args: {} },
      { name: 'generate_image', args: { nodeId } },
      '预算不足，已保留三镜计划。',
    ],
    tools: ['skill', 'canvas_read', 'generate_image'],
    errors: [2],
  }
}
