import { z } from 'zod'
import { digest } from '../lib/content-digest'
import type { KernelDeps } from '../modules/agent-kernel/services/kernel-deps'

const rule = z.object({
  mode: z.enum(['compatible', 'compare', 'active', 'suspended']),
  accounts: z.array(z.string().trim().min(1)).optional(),
  percent: z.number().int().min(0).max(100).optional(),
}).strict()

const rules = z.object({
  generate_shot_videos: rule.optional(),
  generate_asset_images: rule.optional(),
  render_final_cut: rule.optional(),
}).strict()

/** The read queue can be rolled back independently. It never authorizes media execution. */
export const watchRollout = (value?: string) => {
  if (value === undefined) return () => true
  const selection = rule.omit({ mode: true }).parse(JSON.parse(value))
  const accounts = new Set(selection.accounts)
  const percent = selection.percent ?? 0
  return (accountId: string) => accounts.has(accountId) ||
    parseInt(digest(['agent-watch-v1', accountId]).slice(0, 8), 16) % 100 < percent
}

/** Only development without a rollout uses the complete workflow. Even {} is
 * an explicit operator policy. Unlisted tools and accounts remain closed. */
export const executionRollout = (value?: string, environment: 'development' | 'test' | 'production' = 'production'): NonNullable<KernelDeps['executionMode']> => {
  const config = rules.parse(value === undefined ? {} : JSON.parse(value))
  const development = environment === 'development' && value === undefined
  const routes = new Map(Object.entries(config).map(([name, item]) => [name, {
    mode: item!.mode, accounts: new Set(item!.accounts), percent: item!.percent ?? (item!.accounts ? 0 : 100),
  }]))
  return (accountId, tool) => {
    const route = routes.get(tool)
    if (!route) return development && Object.hasOwn(rules.shape, tool) ? 'active' : 'compatible'
    if (route.mode === 'suspended' || route.mode === 'compatible') return route.mode
    if (route.accounts.has(accountId)) return route.mode
    const bucket = parseInt(digest(['agent-execution-v1', accountId]).slice(0, 8), 16) % 100
    return bucket < route.percent ? route.mode : 'compatible'
  }
}
