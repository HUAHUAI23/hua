/** 固定费用和原始 PNG 摘要的 Host 视觉输入。 */
import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ModelKeySchema } from '@hua/contracts'
import { newMediaObjectId, newProjectId } from '@hua/ids'
import type { AnalysisInput, Reference, Sample } from '@hua/reference-video'
import type { VisionRoute } from '@hua/reference-video-local'

export const route: VisionRoute = {
  model: { provider: 'mock', id: 'vision', name: 'Vision', inputModalities: ['text', 'image'], context: { contextWindow: 4096 } },
  maxFrames: 3, maxOutputTokens: 200, tokensPerFrame: 100, messageOverheadTokens: 20,
  currency: 'CNY', inputPerMillion: 1, outputPerMillion: 2,
}

export const input: AnalysisInput = {
  referenceId: brandString<AnalysisInput['referenceId']>('reference'), sampleId: brandString<AnalysisInput['sampleId']>('sample'), model: ModelKeySchema.parse('mock/vision'),
  focus: ['camera', 'style'], instructions: '保留原镜头节奏\n换成海边',
}

export const reference: Reference = {
  referenceId: input.referenceId, scope: { kind: 'project', id: newProjectId() }, mediaId: newMediaObjectId(),
  sha256: 'a'.repeat(64), documentId: brandString<Reference['documentId']>('document'), durationMs: 5000, rev: 1,
}

export const sample: Sample = {
  referenceId: input.referenceId, sampleId: input.sampleId, range: { startMs: 0, endMs: 5000 }, limitations: [],
  frames: [0, 1000, 2000, 3000].map(timeMs => ({
    timeMs, preview: brandString<Sample['frames'][number]['preview']>(String(timeMs)), sha256: createHash('sha256').update(String(timeMs)).digest('hex'),
  })),
}
