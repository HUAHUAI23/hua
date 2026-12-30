import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { agentKeys } from '../../agent-plaza/api/agent-keys'
import { agentsClient } from '../../agent-plaza/api/agents-client'

/**
 * What the production pack's panels read: the workspace's ids and its current facts. The shape
 * is this pack's own; the session shell passes it through unread.
 */
const ShotSchema = z.object({
  visualGaps: z.array(z.string()).optional(),
  waitingImages: z.array(z.string()).optional(),
  videoGaps: z.array(z.string()).optional(),
  waitingVideoImages: z.array(z.string()).optional(),
  id: z.string(), index: z.number(), title: z.string(), seconds: z.number().optional(), target: z.string().optional(), node: z.string().optional(),
  status: z.enum(['not_compiled', 'ready', 'running', 'succeeded', 'failed']), error: z.string().optional(), videoMediaObjectId: z.string().optional(),
  bound: z.array(z.object({ ref: z.string(), missing: z.boolean().optional() })).optional(),
  refs: z.array(z.string()).optional(), unreferenced: z.boolean().optional(), promptEdited: z.boolean().optional(), inputDigest: z.string().optional(),
  stale: z.boolean().optional(), staleReasons: z.array(z.enum(['shot_changed', 'reference_changed', 'style_changed', 'reference_video_changed', 'continuity_changed', 'continuation_unlinked'])).optional(),
  rejection: z.enum(['real_person', 'continued_tail']).optional(),
  continues: z.object({ shot: z.string(), basis: z.string().optional(), between: z.number().optional() }).optional(),
  continuationUnread: z.object({ written: z.string(), reason: z.enum(['no_shot_id', 'itself', 'missing', 'later']) }).optional(), continuedFromEarlierVersion: z.boolean().optional(),
  renderedWithoutContinuation: z.boolean().optional(), waitingFor: z.string().optional(), waitingForIndex: z.number().int().positive().optional(),
  phase: z.enum(['preparing', 'queued', 'submitting', 'submitted', 'receiving', 'reconciling']).optional(),
})
const ReferenceFactSchema = z.object({
  id: z.string(), name: z.string(), status: z.enum(['analyzing', 'ready', 'failed']), version: z.number(),
  method: z.enum(['video', 'frames', 'mixed']).optional(), model: z.string().optional(), durationSeconds: z.number().optional(), aspect: z.string().optional(),
  shotCount: z.number().optional(), unread: z.number().optional(), focus: z.array(z.enum(['style', 'camera', 'narrative', 'structure', 'cast'])),
  cast: z.array(z.object({ id: z.string(), name: z.string(), type: z.string(), use: z.enum(['keep', 'replace', 'drop']), asset: z.string().optional(), states: z.array(z.string()).optional() })),
  allowMediaReference: z.boolean(), limitations: z.array(z.string()).optional(),
  filmedSeconds: z.number().optional(), speech: z.enum(['heard', 'subtitles', 'missing', 'none']).optional(),
  progress: z.object({ done: z.number(), total: z.number(), stage: z.string() }).optional(), error: z.string().optional(),
})
const ViewSchema = z.object({
  workspace: z.object({ projectId: z.string(), episodeId: z.string(), workflowId: z.string() }),
  overview: z.object({
    targetSeconds: z.number().optional(),
    video: z.object({ model: z.string(), minSeconds: z.number().optional(), maxSeconds: z.number().optional(), defaultSeconds: z.number(), aspect: z.string().optional(), unavailable: z.string().optional(), referenceVideos: z.boolean().optional() }).optional(),
    script: z.object({ id: z.string(), version: z.number(), characters: z.number(), updatedAt: z.string() }).optional(),
    storyboard: z.object({ id: z.string(), version: z.number(), updatedAt: z.string() }).optional(),
    style: z.object({ version: z.number(), summary: z.string().optional(), staleShots: z.number().optional() }).optional(),
    reference: ReferenceFactSchema.optional(),
    realPerson: z.object({ on: z.boolean(), available: z.boolean() }).optional(),
    continuity: z.boolean().optional(),
    imagePlan: z.object({
      remaining: z.number().int().nonnegative().optional(),
      planId: z.string(), total: z.number(), ready: z.number(), failed: z.number(), blocked: z.number(), canRetry: z.boolean(),
      issues: z.array(z.object({ title: z.string(), status: z.enum(['failed', 'blocked']), code: z.string(), errorCode: z.string().optional(),
        state: z.string().optional(), view: z.string().optional() })),
    }).optional(),
    assets: z.array(z.object({ ref: z.string(), name: z.string(), type: z.string(), states: z.array(z.object({ ref: z.string(), title: z.string(), images: z.number(), supplied: z.boolean().optional() })) })),
    shots: z.array(ShotSchema),
    editing: z.enum(['simple', 'advanced']).optional(),
    review: z.object({
      used: z.number(),
      limit: z.number(),
      finalChecks: z.number(),
      stopped: z.boolean(),
    }).optional(),
    edit: z.object({
      version: z.number(),
      state: z.enum(['draft', 'review', 'finalized']),
      by: z.enum(['person', 'agent', 'system']),
      clips: z.number(),
      durationMs: z.number(),
      hash: z.string(),
      unusedNewTakes: z.number(),
      missing: z.array(z.string()),
      identicalTo: z.number().optional(),
      recentChanges: z.number().optional(),
    }).optional(),
    finalCut: z.object({
      id: z.string(), status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']), clips: z.number(),
      mediaObjectId: z.string().optional(), clipMedia: z.array(z.string()).optional(), createdAt: z.string(), errorCode: z.string().optional(),
      sourceEdit: z.object({ version: z.number(), hash: z.string() }).optional(), viewed: z.boolean().optional(), staleReasons: z.array(z.string()).optional(),
    }).optional(),
  }),
})
export type ProductionView = z.infer<typeof ViewSchema>
export type ProductionShot = z.infer<typeof ShotSchema>
export type ProductionReference = z.infer<typeof ReferenceFactSchema>

/** The generation approval itself lists the missing inputs. An outstanding
 * request for specific images still takes precedence over this panel action. */
export function videoSelection(view: ProductionView, shots: string[]) {
  const selected = view.overview.shots.filter(shot => shots.includes(shot.id))
  const waiting = [...new Set(selected.flatMap(shot => shot.waitingVideoImages ?? []))]
  const missing = selected.some(shot => shot.videoGaps?.length)
  return { waiting, args: { shots, ...(missing && !waiting.length ? { visualImpact: 'independent' } : {}) } }
}

export const PRODUCTION_PACK = 'production'
const FINAL_CUT_POLL_MS = 5_000

export function useProductionView(sessionId: string, enabled: boolean) {
  return useQuery<ProductionView | null>({
    enabled, queryKey: agentKeys.workspace(sessionId, PRODUCTION_PACK), retry: false,
    // A final cut started from the panel belongs to no agent job, so no session event announces its end: look until it settles.
    refetchInterval: query => {
      const status = query.state.data?.overview.finalCut?.status
      return status === 'queued' || status === 'running' ? FINAL_CUT_POLL_MS : false
    },
    queryFn: async ({ signal }) => {
      const view = await agentsClient.sessions.workspaceView(sessionId, PRODUCTION_PACK, signal)
      return view ? ViewSchema.parse(view) : null
    },
  })
}
