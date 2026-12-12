import { z } from 'zod'

/**
 * Where a run's prompt came from. Market packages are sources of their own: a hidden one is shown
 * to its buyer like the platform's prompts (titles only), a public one like the buyer's own.
 */
export const PromptSourceSchema = z.enum(['system', 'user', 'market_hidden', 'market_public'])
export type PromptSource = z.infer<typeof PromptSourceSchema>

/** Whether an ordinary user may see a run's work process and model calls. */
export const isPromptDetailsVisible = (source: PromptSource | undefined): boolean => source === 'user' || source === 'market_public'
