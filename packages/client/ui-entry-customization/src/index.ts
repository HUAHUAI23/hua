/** Host companion for the browser entry-customization plugin; its configuration reaches the browser through synced Config. */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** Creation behavior projected to the browser. */
export interface Config {
  /** Agent preset composed for a plugin creation draft; the profile must register it. */
  agentPreset: Volatile<string>
  /** Offer creation in the Plugins page's Add plugin menu; for profiles without `ui-agent-preset`, which offers its own. */
  pluginsPage: Volatile<boolean>
}

/** Creation behavior of this profile. */
export const Config = z.object({
  agentPreset: z.string().default('cordis').volatile(),
  pluginsPage: z.boolean().default(false).volatile(),
})

/** Provides no Host behavior. */
export function apply(): void {}
