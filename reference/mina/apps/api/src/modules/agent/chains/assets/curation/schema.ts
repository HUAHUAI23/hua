import {
  AssetCurationPlanSchema,
  type AssetCurationPlan,
} from '@mina/contracts/modules/story-assets'

import { parseJsonValue } from '../../../../../lib/ai/json-output'
import { jsonProtocolParser } from '../../../core/runtime/json-protocol'
import type { ProtocolParser } from '../../../core/runtime/protocol-completion'

/**
 * A state key written with spaces, underscores or capitals ("Window_Black") means the same key
 * as its lowercase hyphenated form; it is read as that. A key with any other character is left
 * as written, so the parser names it and the repair sees why.
 */
export const plainStateKey = (key: string): string => {
  if (!/^[A-Za-z0-9_\s-]+$/.test(key.trim())) return key
  const plain = key.trim().toLowerCase().replace(/[\s_-]+/g, '-').replace(/^-+|-+$/g, '')
  return plain || key
}

/** Reads every state key plainly; a state another operation inherits from follows its new spelling. */
const withPlainStateKeys = (plan: unknown): unknown => {
  const renamed = new Map<string, string>()
  const walk = (value: unknown, rename: (key: string, entry: string) => string | undefined): unknown => {
    if (Array.isArray(value)) return value.map(entry => walk(entry, rename))
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
      [key, typeof entry === 'string' ? rename(key, entry) ?? entry : walk(entry, rename)]))
  }
  const keyed = walk(plan, (key, entry) => {
    if (key !== 'stateKey') return undefined
    const plain = plainStateKey(entry)
    if (plain !== entry) renamed.set(entry, plain)
    return plain
  })
  return renamed.size ? walk(keyed, (key, entry) => key === 'inheritsFrom' ? renamed.get(entry) : undefined) : keyed
}

const strictPlan = jsonProtocolParser(AssetCurationPlanSchema)

/** The curation output protocol parser: a strict JSON operation list, state keys read plainly. */
export const parseCurationPlan: ProtocolParser<AssetCurationPlan> = Object.assign((raw: string) => {
  const json = parseJsonValue(raw)
  return strictPlan(json.ok ? JSON.stringify(withPlainStateKeys(json.value)) : raw)
}, { outputSchema: strictPlan.outputSchema })
