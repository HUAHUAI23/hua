import { INVITE_CODE_PATTERN, normalizeInviteCode } from '@mina/contracts/modules/growth'

const KEY = 'mina.invite'
/** A link opened a month ago and never acted on is no longer an introduction. */
const TTL_MS = 30 * 86_400_000

/**
 * The invitation code travels from `/i/:code` to the sign-up request in local storage, so it
 * survives switching between SMS and password sign-up, a reload, or a detour to read the
 * home page first. Storage can be unavailable (private windows): then there is simply no code.
 */
export const rememberInviteCode = (raw: string): void => {
  const code = normalizeInviteCode(raw)
  if (!INVITE_CODE_PATTERN.test(code)) return
  try { localStorage.setItem(KEY, JSON.stringify({ code, at: Date.now() })) } catch { /* no storage, no invitation */ }
}

export const readInviteCode = (): string | undefined => {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return undefined
    const stored = JSON.parse(raw) as { code?: unknown; at?: unknown }
    if (typeof stored.code !== 'string' || typeof stored.at !== 'number' || Date.now() - stored.at > TTL_MS) return undefined
    return INVITE_CODE_PATTERN.test(stored.code) ? stored.code : undefined
  } catch {
    return undefined
  }
}

export const clearInviteCode = (): void => {
  try { localStorage.removeItem(KEY) } catch { /* nothing to clear */ }
}
