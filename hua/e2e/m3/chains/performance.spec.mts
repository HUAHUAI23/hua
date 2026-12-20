/** CHN §9 在已加载的快照和预热的本地数据库上采样，计时区间不含断言。 */
import { cpus } from 'node:os'
import { SessionId } from '@deepseek-ai/dsh-session'
import { CHAIN_MIGRATIONS, ChainStore } from '@hua/chains'
import { compilePlanGraph, type CompilePlanInput } from '@hua/compiler'
import { ShotIdSchema } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import { newDocumentId } from '@hua/documents'
import { newCanvasId, newMediaObjectId } from '@hua/ids'
import { newAssetId, newVariantId } from '@hua/story-assets'
import { expect, it, onTestFinished } from 'vitest'
import { instruction, video } from './samples.mts'

function p95<T>(run: (index: number) => T, check: (result: T) => void) {
  for (let i = 0; i < 3; i++) check(run(i))
  const times = Array.from({ length: 30 }, (_, i) => {
    const start = performance.now()
    const value = run(i)
    const elapsed = performance.now() - start
    check(value)
    return elapsed
  })
  return times.sort((a, b) => a - b)[28]!
}

it('100 镜引用 500 个资产，逐镜绑定 10 张主图', () => {
  const assets = Array.from({ length: 500 }, (_, i) => {
    const variantId = newVariantId()
    return {
      id: newAssetId(), refKey: 'char_actor' + i, defaultVariantId: variantId,
      variants: [{ id: variantId, refKey: 'var_base' + i, stateKey: 'base', title: '默认' }],
      images: [{ variantId, refKey: 'img_main' + i, mediaId: newMediaObjectId(), isPrimary: true }],
    }
  })
  const input: CompilePlanInput = {
    documentId: newDocumentId(), compilerVersion: 'hua-1', locale: 'zh-Hans', video,
    snapshot: { assets, voices: [], uploads: [] },
    shots: Array.from({ length: 100 }, (_, i) => ({
      shotId: ShotIdSchema.parse('sh_' + (1000 + i)), ordinal: i + 1, title: '合影',
      body: Array.from({ length: 10 }, (_, j) => '@' + assets[(i * 10 + j) % assets.length]!.refKey).join(' '),
    })),
    capabilities: {
      maxReferenceImages: 10, maxReferenceAudio: 0, maxReferenceVideos: 0, maxKeyframeInputs: 1,
      referenceAudioRequiresVisualInput: false, defaultDurationSeconds: 4,
      durations: { text_to_video: [4], reference_images: [4], first_frame: [4] },
    },
  }
  const ms = p95(() => compilePlanGraph(input), result => {
    if (!result.ok) throw new Error(result.code)
    expect(result.insertable).toBe(true)
    expect(result.graph.items).toHaveLength(100)
    expect(result.graph.items.every(item => item.nodes[0]?.nodeType === 'video_generation'
      && item.nodes[0].bindings.length === 10)).toBe(true)
  })
  console.log(cpus()[0]?.model, '编译 p95 ms', ms)
  expect(ms).toBeLessThanOrEqual(200)
})

it('一万次历史运行中按 ID 查询状态', () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('chains', CHAIN_MIGRATIONS)
  const store = new ChainStore(database)
  const scope = { kind: 'canvas', id: newCanvasId() } as const
  const session = SessionId('history')
  const ids = Array.from({ length: 10000 }, (_, i) => {
    const { run } = store.reserve({
      request: {
        scope, locale: 'zh-Hans', chain: 'screenplay', idempotencyKey: String(i),
        intent: { instruction, target: { kind: 'create', title: '回家' } },
      },
      initiator: { author: 'person' }, packDigest: 'digest',
    }, session, 'CNY')
    store.trySettle(run.id, 'cancelled')
    return run.id
  })
  const ms = p95(i => store.get(ids[i * 337]!).run, run => expect(run.status).toBe('cancelled'))
  console.log(cpus()[0]?.model, '查询 p95 ms', ms)
  expect(ms).toBeLessThanOrEqual(50)
})
