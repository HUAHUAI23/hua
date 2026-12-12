import type { AiCapability } from '@mina/contracts/modules/ai-credentials'
import { MEMBERSHIP_BLOCK_CODES, isMembershipBlockCode, type MembershipBlockCode } from '@mina/contracts/modules/growth'

/** Work on the account's own keys was refused, and a membership is what resolves it. */
export interface MembershipBlock {
  code: MembershipBlockCode
  /** `required`: no membership at all; `exhausted`: this window's allowance is used up. */
  reason: 'required' | 'exhausted'
  /** The one capability refused; absent when every own-key capability is. */
  capability?: AiCapability
}

export const membershipBlockOf = (code: string | undefined): MembershipBlock | undefined => {
  const base = code?.split(':')[0]
  if (!isMembershipBlockCode(base)) return undefined
  const capability = MEMBERSHIP_BLOCK_CODES[base]
  return { code: base, reason: base === 'MEMBERSHIP_REQUIRED' ? 'required' : 'exhausted', ...(capability ? { capability } : {}) }
}

/** The stable code an error carries, however deeply it was wrapped. */
export const errorCodeOf = (error: unknown, depth = 0): string | undefined => {
  if (!error || typeof error !== 'object' || depth > 4) return undefined
  if ('code' in error && typeof error.code === 'string') return error.code
  return 'cause' in error ? errorCodeOf(error.cause, depth + 1) : undefined
}

type BlockListener = (block: MembershipBlock, message: string | undefined) => void
const listeners = new Set<BlockListener>()

/**
 * For refusals that have no inline place to explain themselves (a canvas run, a request that
 * failed outright): the workspace shell turns them into one notice with the actions that help.
 */
export const reportMembershipBlock = (block: MembershipBlock, message?: string): void => {
  for (const listener of listeners) listener(block, message)
}

export const subscribeMembershipBlocks = (listener: BlockListener): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
