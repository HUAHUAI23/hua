import type { z } from 'zod'

import { readLenientJson } from '../../../lib/ai/lenient-json'

/**
 * Reads a model's call arguments against the tool's schema, aligning a value whose meaning is
 * plain but whose JSON type is off (docs/design/agent-plaza/20 §6): a number or flag written as a
 * string, one value where a list is expected, an object or list written as a JSON string, an enum
 * value in another case or spelling, `null` for a field it means to leave out. Nothing is guessed:
 * a value is only ever converted to the one value it already spells, a key never renamed or
 * dropped. Arguments that fit as written are returned untouched.
 */
export type CoercedArgs = { success: true; data: unknown; coerced: boolean } | { success: false; error: z.ZodError }

const MAX_ROUNDS = 4
type Path = ReadonlyArray<PropertyKey>
interface Fix { path: Path; value: unknown; remove?: boolean }

const valueAt = (root: unknown, path: Path): unknown =>
  path.reduce<unknown>((value, key) => value && typeof value === 'object' ? (value as Record<PropertyKey, unknown>)[key] : undefined, root)

const spelling = (value: string): string => value.trim().toLowerCase().replace(/[\s-]+/g, '_')

const fixFor = (issue: z.core.$ZodIssue, value: unknown): Fix | undefined => {
  const path = issue.path
  if (issue.code === 'invalid_type') {
    if (value === null && path.length) return { path, value: undefined, remove: true }
    const expected = issue.expected
    if (typeof value === 'string') {
      const text = value.trim()
      if ((expected === 'number' || expected === 'int') && text && Number.isFinite(Number(text))) return { path, value: Number(text) }
      if (expected === 'boolean' && /^(true|false)$/i.test(text)) return { path, value: text.toLowerCase() === 'true' }
      if (expected === 'array' || expected === 'object') {
        const parsed = /^[[{]/.test(text) ? readLenientJson(text) : undefined
        if (parsed?.ok && (expected === 'array') === Array.isArray(parsed.value) && parsed.value && typeof parsed.value === 'object') return { path, value: parsed.value }
      }
    }
    if (expected === 'string' && (typeof value === 'number' || typeof value === 'boolean')) return { path, value: String(value) }
    if (expected === 'array' && value !== undefined && value !== null && !Array.isArray(value)) return { path, value: [value] }
    return undefined
  }
  if (issue.code === 'invalid_value' && typeof value === 'string') {
    const matches = issue.values.filter((option): option is string => typeof option === 'string' && spelling(option) === spelling(value))
    return matches.length === 1 && matches[0] !== value ? { path, value: matches[0] } : undefined
  }
  return undefined
}

/** The fixes for one issue; a union is fixed by its first branch whose issues all have one. */
const fixesFor = (issue: z.core.$ZodIssue, root: unknown): Fix[] | undefined => {
  if (issue.code === 'invalid_union') {
    for (const branch of issue.errors) {
      const fixes = branch.map(inner => fixFor({ ...inner, path: [...issue.path, ...inner.path] } as z.core.$ZodIssue, valueAt(root, [...issue.path, ...inner.path])))
      if (fixes.length && fixes.every(Boolean)) return fixes as Fix[]
    }
    return undefined
  }
  const fix = fixFor(issue, valueAt(root, issue.path))
  return fix ? [fix] : undefined
}

const apply = (root: unknown, fix: Fix): unknown => {
  if (!fix.path.length) return fix.value
  const parent = valueAt(root, fix.path.slice(0, -1))
  if (!parent || typeof parent !== 'object') return root
  const key = fix.path.at(-1)!
  if (fix.remove && !Array.isArray(parent)) delete (parent as Record<PropertyKey, unknown>)[key]
  else (parent as Record<PropertyKey, unknown>)[key] = fix.value
  return root
}

export const coerceArgs = (schema: z.ZodType, args: unknown): CoercedArgs => {
  let parsed = schema.safeParse(args)
  if (parsed.success) return { success: true, data: parsed.data, coerced: false }
  let current: unknown = args === undefined ? undefined : structuredClone(args)
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const fixes = parsed.error.issues.map(issue => fixesFor(issue, current)).filter((found): found is Fix[] => found !== undefined).flat()
    if (!fixes.length) break
    for (const fix of fixes) current = apply(current, fix)
    parsed = schema.safeParse(current)
    if (parsed.success) return { success: true, data: parsed.data, coerced: true }
  }
  return { success: false, error: parsed.error }
}
