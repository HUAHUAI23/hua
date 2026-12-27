/** Host 参考片持久化插件。 */
import type { Context } from '@deepseek-ai/cordis'
import { registerRestartProbe } from '@hua/restart-guard'
import { z } from 'zod'
import { activeRun, REFERENCE_VIDEO_MIGRATIONS } from './migrations.ts'
import { referenceProjectScope } from './scope.ts'

export { REFERENCE_VIDEO_MIGRATIONS }
export { StoryboardReadError } from './storyboard.ts'
export type { ShotChange } from './edit.ts'
export type { SamplingOptions } from './sampling.ts'
export { createReferenceStorage, type LocalReference, type ReferenceAccess } from './storage.ts'

/** 本地参考片插件名。 */
export const name = 'hua-reference-video-local'

/** 参考片与原片引用共用 Host 数据库。 */
export const inject = ['huaDb', 'mediaStore']

/** @param ctx - 管理迁移、备份和媒体引用注册的 Host。 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('reference_video', REFERENCE_VIDEO_MIGRATIONS), 'reference video migrations')
  registerRestartProbe(ctx, 'compose', () => ctx.huaDb.read(db => ({
    count: z.int().parse(db.get(`SELECT COUNT(*) AS count FROM reference_runs WHERE ${activeRun}`)?.count),
  })))
  ctx.effect(() => ctx.huaDb.registerBackupTable({ table: 'reference_videos', entityType: 'reference_video' }), 'reference videos')
  ctx.effect(() => ctx.mediaStore.registerOwnerKind('reference_video', 'backup'), 'reference video originals')
  ctx.inject(['canvas'], scope => {
    scope.effect(() => scope.mediaStore.registerOwnerScope('reference_video', referenceProjectScope(scope.huaDb, scope.canvas)), 'reference video project scope')
  })
}

export type { VisionBatch, VisionPricing, VisionRoute } from './vision-plan.ts'
export { createReferenceVision, readVisionRequests, type VisionHost, type VisionRecord } from './vision.ts'
export {
  mergeVisionBatches, VisionCutSchema, type VisionBatchReply, type VisionGap, type VisionMerge,
} from './vision-merge.ts'
export { parseVisionBatchReply } from './parse-reply.ts'
export {
  createReferenceAnalysis, readReferenceReservations, type LocalRefRun, type ReferenceAnalysisAccess,
  type ReferenceAnalysisHost, type ReferenceAnalysisOptions, type RunUsage,
} from './analysis.ts'
export { ReferenceController } from './controller.ts'
