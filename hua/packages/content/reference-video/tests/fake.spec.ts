/** 使用内存 DOC、固定预览帧和手动完成的 job 运行 REF 共用用例。 */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { ModelKeySchema, ShotIdSchema } from '@hua/contracts'
import { createFakeDocuments, type DocumentScope } from '@hua/documents'
import { newCanvasId, newMediaObjectId, newProjectId } from '@hua/ids'
import {
  createFakeReferenceVideo, type FramePreview, type ReferenceChanged, type RefProgress, type RefRunId, type Shot,
} from '@hua/reference-video'
import { describe, onTestFinished } from 'vitest'
import { referenceVideoContract } from './contract.ts'

const model = ModelKeySchema.parse('test-vision')
const sessionId = SessionId('local')
const candidates: Shot[] = [0, 1000].map((startMs, index) => ({
  shotId: ShotIdSchema.parse('sh_000' + String(index)), startMs, endMs: startMs + 1000, frameMs: [startMs],
  framing: '近景', camera: '固定', action: '招手', transition: '切', videoPrompt: '向镜头挥手', refs: [], limitations: [],
}))

function setup() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const documents = createFakeDocuments()
  function domain(scope: DocumentScope) {
    const doc = documents.create(scope, { kind: 'storyboard', title: '分镜', content: '', author: 'person' })
    return { scope, documentId: doc.id, mediaId: newMediaObjectId() }
  }
  const home = domain({ kind: 'project', id: newProjectId() })
  const other = domain({ kind: 'canvas', id: newCanvasId() })
  const secondMediaId = newMediaObjectId()
  let scope = home.scope
  const frames = [1999, 1000, 0, 0, 2000].map(timeMs => ({
    timeMs, sha256: timeMs.toString(16).padStart(64, '0'), preview: brandString<FramePreview>('frame-' + String(timeMs)),
  }))
  const source = { durationMs: 2000, sha256: 'a'.repeat(64), hasVideo: true, frames }
  const changed: ReferenceChanged[] = []
  const progress: RefProgress[] = []
  const fake = createFakeReferenceVideo({
    current: () => ({ scope, sessionId }),
    documents,
    media: (owner, id) => {
      if (owner.id === home.scope.id && (id === home.mediaId || id === secondMediaId)) return source
      if (owner.id === other.scope.id && id === other.mediaId) return source
    },
    model: key => key === model ? { maxFrames: 3, maxOutputTokens: 4096, cost: { amount: 2, currency: 'CNY' } } : undefined,
    changed: event => { changed.push(event) },
    progress: event => { progress.push(event) },
  })
  ctx.provide('referenceVideo', fake)
  return {
    service: ctx.referenceVideo, documents, home, other, secondMediaId, sessionId, model, source,
    changed, progress, select: (value: DocumentScope) => { scope = value },
    start: (id: RefRunId) => { fake.start(id) },
    finish: (id: RefRunId) => { fake.settle(id, { state: 'succeeded', shots: candidates }) },
  }
}

describe('ctx.referenceVideo 内存服务', () => {
  referenceVideoContract(setup)
})
