import type { z } from 'zod'
import { KnowledgeSourceSpanSchema } from '@mina/contracts/modules/knowledge'
import { textHash } from './content-fingerprint'

export function validateSourceSpan(text: string, input: z.input<typeof KnowledgeSourceSpanSchema>): boolean {
  const result = KnowledgeSourceSpanSchema.safeParse(input)
  if (!result.success) return false
  const span = result.data
  return Array.from(text).slice(span.charStart, span.charEnd).join('') === span.quote && textHash(span.quote) === span.quoteHash
}
