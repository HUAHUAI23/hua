import { z } from 'zod'

export const DEFAULT_MOGU_PORTAL_URL = 'https://751855.wengaocloud.com/'
export const MoguInviteCodeSchema = z.string().trim().max(128).regex(/^[^\s\u0000-\u001f\u007f]*$/)
const portalUrl = z.string().trim().min(1).max(2000).pipe(z.url()).refine(value => {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
  } catch { return false }
})
export const MoguReferralConfigSchema = z.object({
  portalUrl,
  defaultInviteCode: MoguInviteCodeSchema,
})
export const MoguReferralSettingsSchema = z.object({
  config: MoguReferralConfigSchema,
  revision: z.number().int().nonnegative(),
})
export const SaveMoguReferralSettingsSchema = z.object({
  config: MoguReferralConfigSchema,
  expectedRevision: z.number().int().nonnegative(),
})
export const MoguUserInviteSchema = z.object({ inviteCode: MoguInviteCodeSchema })
export const MoguPortalLinkSchema = z.object({ url: z.url().max(3000) })
export type MoguReferralConfig = z.infer<typeof MoguReferralConfigSchema>
export type MoguReferralSettings = z.infer<typeof MoguReferralSettingsSchema>
export type SaveMoguReferralSettings = z.infer<typeof SaveMoguReferralSettingsSchema>
export type MoguUserInvite = z.infer<typeof MoguUserInviteSchema>
export type MoguPortalLink = z.infer<typeof MoguPortalLinkSchema>

/** Replace any embedded invitation, retaining the destination's other query parameters and hash. */
export function moguPortalUrl(portalUrl: string, inviteCode: string): string {
  const url = new URL(portalUrl)
  url.searchParams.delete('invite_code')
  if (inviteCode) url.searchParams.set('invite_code', inviteCode)
  return url.toString()
}
