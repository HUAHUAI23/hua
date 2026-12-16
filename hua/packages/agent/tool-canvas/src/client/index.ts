import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { zh } from './strings.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { canvasTool: keyof typeof zh }
}

/** Keep canvas tool views owned by @hua/ui-cards. */
export function apply(): void {}
