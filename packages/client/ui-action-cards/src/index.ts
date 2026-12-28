/** Host companion of the browser card frame; its configuration reaches the browser through synced Config. */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** Card display settings projected to the browser. */
export interface Config {
  /** Card actions this profile never shows, neither with their own body nor as the dismiss-only fallback. */
  hiddenActions: Volatile<string[]>
}

/** Card display of this profile. */
export const Config = z.object({
  hiddenActions: z.array(z.string()).default([]).volatile(),
})

/** Provides no Host behavior. */
export function apply(): void {}
