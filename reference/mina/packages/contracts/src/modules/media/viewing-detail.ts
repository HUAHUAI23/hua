import { z } from 'zod'

/**
 * How much picture a model is shown when it looks at a video (docs/design/agent-plaza/30 §A1):
 * `quality` sends every still at the source's own resolution, one image each, and costs more input
 * tokens; `economy` puts several stills on one image, each scaled to a size where faces and
 * bodies stay readable. The person chooses it when starting a session.
 */
export const ViewingDetailSchema = z.enum(['quality', 'economy'])
export type ViewingDetail = z.infer<typeof ViewingDetailSchema>
export const DEFAULT_VIEWING_DETAIL: ViewingDetail = 'economy'
