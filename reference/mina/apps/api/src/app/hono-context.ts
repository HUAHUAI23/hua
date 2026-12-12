import type { MinaLocale } from '@mina/i18n'

declare module 'hono' {
  interface ContextVariableMap {
    locale: MinaLocale
    trustProxyHeaders: boolean
    trustedProxyHops: number
    browserAllowedOrigins: readonly string[]
    scriptAccountId: string
    scriptProcessAdmin: boolean
    chatProcessAdmin: boolean
    chatStreamAccountId: string
    freeChatAccountId: string
  }
}
