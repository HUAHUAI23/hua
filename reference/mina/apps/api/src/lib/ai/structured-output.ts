import { APICallError,jsonSchema,zodSchema } from 'ai'
import type { ZodType } from 'zod'
import { restoreOptionalJsonFields } from './optional-json-fields'
export { unwrapJsonFence } from './json-output'

type JsonSchema = Parameters<typeof jsonSchema>[0]
export type StructuredOutputMode = 'schema' | 'json' | 'text'
export const STRUCTURED_OUTPUT_DIALECT = 'portable-v2'

/** Change only the wire representation. The original Zod schema remains authoritative. */
export function portableJsonSchema(schema: JsonSchema): JsonSchema {
  const visit = (node: unknown): unknown => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node
    const result = { ...node } as Record<string, unknown>
    delete result.$schema
    if ('const' in result) {
      const value = result.const
      delete result.const
      if (typeof value === 'number') result.description = [result.description, `Required value: ${value}.`].filter(Boolean).join(' ')
      else result.enum = [value]
    }
    // Provider schemas describe shape only. Data bounds and string conventions
    // are checked locally after extraction; they never apply to creative prose.
    for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
      'minLength', 'maxLength', 'pattern', 'format', 'minItems', 'maxItems', 'uniqueItems', 'default']) delete result[key]
    // Traverse schema positions, never user property names or enum/default values.
    for (const key of ['properties', 'patternProperties', '$defs', 'definitions'] as const) {
      const value = result[key]
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        result[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, visit(child)]))
      }
    }
    for (const key of ['items', 'additionalProperties', 'contains', 'not', 'if', 'then', 'else'] as const) {
      if (key in result) result[key] = Array.isArray(result[key]) ? result[key].map(visit) : visit(result[key])
    }
    for (const key of ['anyOf', 'oneOf', 'allOf', 'prefixItems'] as const) {
      if (Array.isArray(result[key])) result[key] = result[key].map(visit)
    }
    if (result.type === 'object' && result.properties && typeof result.properties === 'object') {
      const properties = result.properties as Record<string, unknown>
      const required = Array.isArray(result.required) ? result.required : []
      result.properties = Object.fromEntries(Object.entries(properties).map(([key, child]) =>
        [key, required.includes(key) ? child : { anyOf: [child, { type: 'null' }] }]))
      result.required = Object.keys(properties)
    }
    if (result.oneOf && !result.anyOf) {
      result.anyOf = result.oneOf
      delete result.oneOf
    }
    return result
  }
  return visit(schema) as JsonSchema
}

/** Open object maps / unconstrained values have no portable strict-provider
 * representation. Keep them on JSON/text extraction, with the original local schema. */
export function supportsNativeShape(schema: JsonSchema): boolean {
  const visit = (node: any): boolean => {
    if (!node || typeof node !== 'object') return false
    if (node.anyOf) return node.anyOf.every(visit)
    if (node.type === 'object') return node.additionalProperties === false
      && Object.keys(node.properties ?? {}).length > 0 && Object.values(node.properties).every(visit)
    if (node.type === 'array') return visit(node.items)
    return ['string', 'number', 'integer', 'boolean', 'null'].includes(node.type)
  }
  return visit(schema)
}

export function portableOutputSchema<T>(schema: ZodType<T>) {
  const original = zodSchema(schema).jsonSchema
  // Native strict schemas require every property. Null means omitted only for
  // originally optional properties; explicit required nullable values survive.
  return jsonSchema<T>(portableJsonSchema(original), {
    validate: async (value) => {
      const result = await schema.safeParseAsync(restoreOptionalJsonFields(value, original))
      return result.success ? { success: true, value: result.data } : { success: false, error: result.error }
    },
  })
}

/** Only a definitive request-format rejection permits a fallback; never retry generated output or outages. */
export function isStructuredOutputRejection(error: unknown): boolean {
  if (error && typeof error === 'object' && 'structuredOutputRejected' in error && error.structuredOutputRejected === true
    && 'statusCode' in error && [400, 422].includes(Number(error.statusCode))) return true
  if (!APICallError.isInstance(error) || ![400, 422].includes(error.statusCode ?? 0)) return false
  let message = error.message
  try {
    const body = JSON.parse(error.responseBody ?? '{}')
    if (typeof body.error?.message === 'string') message = body.error.message
    message = [message, body.error?.param, body.error?.code].filter((part) => typeof part === 'string').join(' ')
  } catch { /* The provider's error message is still available. */ }
  return /response[_ .]?(?:format|schema|json[_ .]?schema)|json[_ .]?schema|structured[_ ]outputs?/i.test(message)
    && /unknown|unrecognized|unsupported|not supported|does not support|only support|invalid|not (?:allowed|permitted|available|enabled)|must|required|should be|cannot find field/i.test(message)
}
