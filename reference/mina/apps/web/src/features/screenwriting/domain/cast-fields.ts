export interface CastField { name: string; text: string; original?: unknown; originalText?: string }
export const castFields = (attributes: Record<string, unknown>): CastField[] => Object.entries(attributes).map(([name, original]) => {
  const text = typeof original === 'string' ? original : JSON.stringify(original, null, 2) ?? ''
  return { name, text, original, originalText: text }
})
export const castAttributes = (fields: CastField[]): Record<string, unknown> => Object.fromEntries(fields.filter(field => field.name.trim()).map(field => {
  if (field.originalText === field.text) return [field.name.trim(), field.original]
  let value: unknown = field.text
  try { value = JSON.parse(field.text) } catch {}
  return [field.name.trim(), value]
}))
