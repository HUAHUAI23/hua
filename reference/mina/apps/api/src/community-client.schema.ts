/** Typed routes of the community page, merged into the web client's `AppType`. */
import type { z } from 'zod'
import type * as C from '@mina/contracts/modules/community'

type Json<I, O, S extends number = 200> = { input: I; output: O; outputFormat: 'json'; status: S }
type Kind = { param: { kind: C.CommunityChannelKind } }
type Item<T> = { item: T }

export type CommunityClientSchema = {
  '/api/community': { $get: Json<{}, Item<C.PublicCommunity>> }
  '/api/admin/community': {
    $get: Json<{}, Item<C.AdminCommunityView>>
    $put: Json<{ json: z.input<typeof C.SaveCommunityConfigSchema> }, Item<C.AdminCommunityView>>
  }
  /** The original image's bytes, served from the API origin so the browser may draw it. */
  '/api/admin/community/channels/:kind/source': { $get: { input: Kind; output: string; outputFormat: 'text'; status: 200 } }
}
