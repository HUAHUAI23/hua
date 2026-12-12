import type { z } from 'zod'
import type * as P from '@mina/contracts/modules/workspace-promotions'

type Json<I, O, S extends number = 200> = { input: I; output: O; outputFormat: 'json'; status: S }
type Item<T> = { item: T }

export type WorkspacePromotionsClientSchema = {
  '/api/workspace-promotions': { $get: Json<{}, Item<P.PublicWorkspacePromotions>> }
  '/api/workspace-promotions/modal-image': { $get: { input: { query: { theme: P.WorkspacePromotionTheme } }; output: string; outputFormat: 'text'; status: 200 } }
  '/api/admin/workspace-promotions': {
    $get: Json<{}, Item<P.AdminWorkspacePromotionsView>>
    $put: Json<{ json: z.input<typeof P.SaveWorkspacePromotionsConfigSchema> }, Item<P.AdminWorkspacePromotionsView>>
  }
  '/api/admin/workspace-promotions/modal-image': { $get: { input: { query: { theme: P.WorkspacePromotionTheme } }; output: string; outputFormat: 'text'; status: 200 } }
}
