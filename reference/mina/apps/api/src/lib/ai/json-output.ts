import type { z } from 'zod'
import { zodSchema } from 'ai'
import { restoreOptionalJsonFields } from './optional-json-fields'

export type JsonOutputResult<T> = { ok: true; value: T } | { ok: false; errors: string[] }

/** Normalize one transport wrapper only. Never guess missing content or edit JSON string values. */
export const unwrapJsonFence = (raw: string): string => {
  // Invisible marks at the edges (a zero-width space some relays prepend, a byte-order mark) are transport noise.
  const text = raw.replace(/^[\s\u200B\u200C\u200D\u2060\uFEFF]+|[\s\u200B\u200C\u200D\u2060\uFEFF]+$/g, '')
  return /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text)?.[1] ?? text
}

export const parseJsonValue = (raw: string): JsonOutputResult<unknown> => {
  try { return { ok: true, value: JSON.parse(unwrapJsonFence(raw)) } }
  catch (error) { return { ok: false, errors: [error instanceof Error ? error.message : 'Invalid JSON.'] } }
}

export const jsonOutputParser = <Schema extends z.ZodType>(schema: Schema) => Object.assign((raw: string): JsonOutputResult<z.infer<Schema>> => {
  const json = parseJsonValue(raw)
  if (!json.ok) return json
  let result = schema.safeParse(json.value)
  if (!result.success) {
    try { result = schema.safeParse(restoreOptionalJsonFields(json.value, zodSchema(schema).jsonSchema)) }
    catch { /* A schema without a JSON representation keeps its original local validation. */ }
  }
  return result.success ? { ok: true, value: result.data } : {
    ok: false, errors: result.error.issues.map(issue => `${issue.path.join('.') || '$'}: ${issue.message}`),
  }
}, { outputSchema: schema })
