/**
 * Plain-language status for an AI channel or connection: the router's live view (cooling down
 * after a failure) and the last recorded error, worded the same on every settings page.
 */
import type { ChannelFault, ChannelHealthView } from '@mina/contracts/schemas/ai-routing'
import type { WebMessages as Messages } from '../../lib/i18n-messages'

/** "45 sec" / "3 min" until a cooling channel is tried first again; undefined once it is due. */
export const cooldownText = (health: ChannelHealthView, m: Messages, now = Date.now()): string | undefined => {
  const remaining = health.state === 'cooling' && health.until ? Date.parse(health.until) - now : 0
  if (remaining <= 0) return undefined
  return remaining < 60_000
    ? m.form_duration_seconds({ seconds: Math.ceil(remaining / 1000) })
    : m.form_duration_minutes({ minutes: Math.ceil(remaining / 60_000) })
}

export const faultLabel = (fault: ChannelFault, m: Messages): string => ({
  auth: m.system_channel_fault_auth(),
  quota: m.system_channel_fault_quota(),
  not_found: m.system_channel_fault_not_found(),
  endpoint: m.system_channel_fault_endpoint(),
  rate_limited: m.system_channel_fault_rate_limited(),
  unavailable: m.system_channel_fault_unavailable(),
})[fault]

/** Recorded error codes come from the router (`PROVIDER_*`) and from connection tests (`AI_PROVIDER_*`). */
export const errorCodeFault = (code: string): ChannelFault => {
  if (/AUTH_FAILED|PERMISSION_DENIED|CREDENTIAL_INVALID/.test(code)) return 'auth'
  if (/QUOTA/.test(code)) return 'quota'
  if (/ENDPOINT_INVALID|PATH_NOT_FOUND/.test(code)) return 'endpoint'
  if (/MODEL_UNAVAILABLE|NOT_FOUND/.test(code)) return 'not_found'
  if (/RATE_LIMITED/.test(code)) return 'rate_limited'
  return 'unavailable'
}
