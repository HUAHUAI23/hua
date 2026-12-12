import { z } from 'zod'

/**
 * A package a buyer holds through the market: it carries no prompts of its own and resolves to the
 * listing's current approved version at run time. Kept free of other contract imports so the
 * agent and screenwriting contracts can embed it.
 */
export const MarketShellSchema = z.object({
  purchaseId: z.string().min(1).optional(),
  listingId: z.string().min(1),
  title: z.string(),
  sellerName: z.string(),
  visibility: z.enum(['public', 'hidden']),
  /** False once the licence was revoked or the listing removed; bound scripts then use the platform method. */
  usable: z.boolean(),
  /** A trial package: only the trial scope, only in its trial script or conversation. */
  trial: z.boolean().optional(),
})
export type MarketShell = z.infer<typeof MarketShellSchema>

/** Where a personal package was copied from, kept for reviewers. */
export const MarketOriginSchema = z.object({ listingId: z.string().min(1), versionId: z.string().min(1).optional() })
export type MarketOrigin = z.infer<typeof MarketOriginSchema>
