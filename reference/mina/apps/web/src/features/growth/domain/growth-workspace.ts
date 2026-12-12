import { z } from 'zod'

export const growthWorkspaceSearchSchema = z.object({
  view: z.enum(['overview', 'orders', 'members']).catch('overview').default('overview'),
  range: z.enum(['7d', '30d', '90d', 'custom']).catch('30d').default('30d'),
  from: z.iso.date().optional().catch(undefined),
  to: z.iso.date().optional().catch(undefined),
  environment: z.enum(['production', 'sandbox']).catch('production').default('production'),
  orderStatus: z.enum(['all', 'pending', 'paid', 'cancelled', 'expired']).catch('all').default('all'),
  memberStatus: z.enum(['all', 'active', 'expiring', 'expired', 'permanent']).catch('active').default('active'),
  q: z.string().max(100).optional(),
  tierId: z.string().optional(),
  source: z.enum(['trial', 'purchase', 'admin', 'voucher']).optional().catch(undefined),
  userId: z.string().optional(),
})
export type GrowthWorkspaceSearch = z.infer<typeof growthWorkspaceSearchSchema>
export type GrowthWorkspaceChange = (patch: Partial<GrowthWorkspaceSearch>) => void
