import type { AgentAutonomy, AgentSessionSettings } from '@mina/contracts/modules/agent-kernel'
import type { MinaLocale } from '@mina/i18n'

import type { AgentTool, CapabilityPack } from './capability'

/**
 * An agent (docs/design/agent-plaza/08 §3): who it is and how it works with a person. It owns no
 * capability; it selects packs. A fact that holds for every agent using a capability belongs to
 * the pack, not here.
 */
export interface AgentManifest {
  key: string
  /** Raised when the identity, the guides or the selection of tools changes. */
  version: number
  titleMessageKey: string
  descriptionMessageKey: string
  highlights: readonly string[]
  starters: ReadonlyArray<{ labelMessageKey: string; textMessageKey: string }>
  packs: readonly string[]
  tools?: { include?: readonly string[]; exclude?: readonly string[] }
  /** Identity and the standards of collaboration; a standard that applies only under some session settings reads them. */
  identity(locale: MinaLocale, settings?: AgentSessionSettings): string
  /** Know-how loaded on demand; only `summary` is always in the prompt. */
  guides: ReadonlyArray<{ key: string; summary(locale: MinaLocale): string; content(locale: MinaLocale): string }>
  defaults: { autonomy: AgentAutonomy; model?: string }
}

export interface ResolvedAgent {
  manifest: AgentManifest
  packs: readonly CapabilityPack[]
  /** Every pack tool this agent may call, with the pack that owns it. */
  tools: ReadonlyArray<{ pack: CapabilityPack; tool: AgentTool }>
}

/** Where agents come from. Code today; a database-backed source can be merged in behind this. */
export interface AgentCatalog {
  list(): ResolvedAgent[]
  get(key: string): ResolvedAgent | undefined
  /** Only for existing receipts. This path must never offer tools or admit new work. */
  settlement?(key: string, name: string, version: number): ResolvedAgent | undefined
}

const registered = (pack: CapabilityPack, tool: AgentTool) => {
  const spec = tool.execution
  const invalid = (reason: string): never => { throw new Error(`Invalid execution declaration for ${pack.key}.${tool.name}: ${reason}.`) }
  if (tool.direct && tool.sideEffect === 'spend' && !tool.planned) invalid('paid panel actions require a plan')
  if (!spec || spec.kind === 'local') {
    if (tool.kind === 'job' || tool.planned) invalid('external work must be declared')
    return { pack, tool }
  }
  if (!Number.isSafeInteger(spec.version) || spec.version < 1 || tool.version !== undefined && tool.version !== spec.version) invalid('handler version')
  if (tool.local || spec.plan === 'required' !== Boolean(tool.planned)) invalid('plan handler')
  if (spec.query === 'receipt' && !tool.reconcile) invalid('receipt lookup')
  if (spec.cancellable && !tool.cancel) invalid('cancellation')
  if (tool.planned && (spec.query !== 'receipt' || !tool.planned.receipt || !tool.planned.prepare || !spec.targets.length)) invalid('planned settlement')
  for (const kind of [...spec.targets, ...spec.observations ?? []]) if (!pack.probes[kind]) invalid(`missing probe for ${kind}`)
  return { pack, tool: (tool.version ?? 1) === spec.version ? tool : { ...tool, version: spec.version } }
}

export const resolveAgent = (manifest: AgentManifest, packs: readonly CapabilityPack[]): ResolvedAgent => {
  const selected = manifest.packs.map(key => {
    const pack = packs.find(entry => (entry.name ?? entry.key) === key)
    if (!pack) throw new Error(`Agent ${manifest.key} selects an unknown capability pack: ${key}.`)
    return pack
  })
  const include = manifest.tools?.include, exclude = manifest.tools?.exclude ?? []
  const tools = selected.flatMap(pack => pack.tools
    .filter(tool => (!include || include.includes(tool.name)) && !exclude.includes(tool.name))
    .map(tool => registered(pack, tool)))
  const names = tools.flatMap(({ tool }) => [tool.name, ...(tool.formerNames ?? [])].map(name => name.toLowerCase()))
  const duplicate = names.find((name, index) => names.indexOf(name) !== index)
  if (duplicate) throw new Error(`Agent ${manifest.key} sees two tools named ${duplicate}.`)
  return { manifest, packs: selected, tools }
}
