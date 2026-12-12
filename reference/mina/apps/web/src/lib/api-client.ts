import type { AppType } from '@mina/api/client'
import { hc } from 'hono/client'

import { webEnv } from '../config/env'
import { getCurrentLocaleForRequest } from '../app/locale-storage'
import { readStoredAuthToken } from '../features/auth/auth-session'

/** Declared, not inferred: the route map is larger than TypeScript will print for an inferred export. */
type ApiClient = ReturnType<typeof hc<AppType>>

export const getApiClientHeaders = () => {
  const token = readStoredAuthToken()
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'X-Mina-Locale': getCurrentLocaleForRequest(),
  }
}

export const apiClient: ApiClient = hc<AppType>(webEnv.apiBaseUrl, {
  headers: getApiClientHeaders,
  init: {
    credentials: 'include',
  },
})
