import { z } from 'zod'

const isHttpOrigin = (value: string): boolean => {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      && url.pathname === '/' && !url.search && !url.hash && !/[\s\\*]/.test(value)
  } catch { return false }
}

/** Store canonical origins so HTTP CORS and WebSocket handshakes use the same exact allowlist. */
export const BrowserOriginSchema = z.string().trim().min(1).max(2048)
  .refine(isHttpOrigin).transform(value => new URL(value).origin)
export const BrowserAllowedOriginsSchema = z.array(BrowserOriginSchema).min(1).max(100)
  .transform(origins => [...new Set(origins)])
export const BrowserAccessConfigSchema = z.object({ allowedOrigins: BrowserAllowedOriginsSchema })
export const SaveBrowserAccessSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  config: BrowserAccessConfigSchema,
})
export const ResetBrowserAccessSchema = z.object({ expectedRevision: z.number().int().nonnegative() })
export const BrowserAccessViewSchema = z.object({
  source: z.enum(['env', 'database']),
  revision: z.number().int().nonnegative(),
  config: BrowserAccessConfigSchema,
  defaults: BrowserAccessConfigSchema,
  updatedAt: z.string().datetime().optional(),
})
export type BrowserAccessConfig = z.infer<typeof BrowserAccessConfigSchema>
export type SaveBrowserAccess = z.infer<typeof SaveBrowserAccessSchema>
export type BrowserAccessView = z.infer<typeof BrowserAccessViewSchema>

export const parseBrowserAllowedOrigins = (value: string): string[] =>
  BrowserAllowedOriginsSchema.parse(value.split(','))
