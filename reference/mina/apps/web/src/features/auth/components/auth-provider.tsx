import type { PropsWithChildren } from 'react'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import type { AuthResponse, AuthSession, AuthUser } from '@mina/contracts/modules/accounts'

import { ApiClientError } from '../../../lib/http'
import { clearStoredAuthSession, readStoredAuthSession, storeAuthSession } from '../auth-session'
import { logoutSession, refreshSessionCookie } from '../api/auth.client'
import { reportUserActivityVisit } from '../../user-activity/api/user-activity.client'

interface AuthContextValue {
  auth: AuthResponse | null
  contentAuthReady: boolean
  isAuthenticated: boolean
  logout: () => void
  session: AuthSession | null
  setAuthenticatedSession: (authSession: AuthResponse) => void
  updateAuthenticatedUser: (user: AuthUser) => void
  user: AuthUser | null
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: PropsWithChildren) {
  const [auth, setAuth] = useState<AuthResponse | null>(() => readStoredAuthSession())
  const [contentAuthReady, setContentAuthReady] = useState(() => !readStoredAuthSession())

  const value = useMemo<AuthContextValue>(() => {
    const setAuthenticatedSession = (authSession: AuthResponse) => {
      storeAuthSession(authSession)
      setAuth(authSession)
      setContentAuthReady(true)
    }

    const logout = () => {
      clearStoredAuthSession()
      setAuth(null)
      setContentAuthReady(true)
      void logoutSession().catch(() => {
        // Local logout should not be blocked by a failed best-effort cookie clear.
      })
    }

    const updateAuthenticatedUser = (user: AuthUser) => {
      setAuth((current) => {
        if (!current) {
          return current
        }
        const next = {
          ...current,
          user,
        }
        storeAuthSession(next)
        return next
      })
    }

    return {
      auth,
      contentAuthReady,
      isAuthenticated: Boolean(auth),
      logout,
      session: auth?.session ?? null,
      setAuthenticatedSession,
      updateAuthenticatedUser,
      user: auth?.user ?? null,
    }
  }, [auth, contentAuthReady])

  const sessionToken = auth?.session.token

  // A session restored from local storage has a valid token but may
  // have lost its cookie (expired/cleared); re-establish it so browser
  // `<img>` content and websocket requests authenticate. A 401 means
  // the token itself is no longer valid — drop the session.
  useEffect(() => {
    if (!sessionToken) {
      setContentAuthReady(true)
      return
    }
    let cancelled = false
    setContentAuthReady(false)
    void refreshSessionCookie()
      .then((refreshed) => {
        if (!cancelled) {
          storeAuthSession(refreshed)
          setAuth(refreshed)
          setContentAuthReady(true)
          const visitKey = `mina:user-activity-visit:${refreshed.user.id}:${new Date().toISOString().slice(0, 10)}`
          try {
            if (window.localStorage.getItem(visitKey) !== '1') {
              void reportUserActivityVisit().then(() => window.localStorage.setItem(visitKey, '1')).catch(() => {})
            }
          } catch {
            void reportUserActivityVisit().catch(() => {})
          }
        }
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return
        }
        setContentAuthReady(true)
        if (error instanceof ApiClientError && error.status === 401) {
          clearStoredAuthSession()
          setAuth(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [sessionToken])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

/** For shared pieces that only adapt to who is signed in, and may render where no session exists. */
export const useOptionalAuth = () => useContext(AuthContext)

export const useAuth = () => {
  const auth = useContext(AuthContext)

  if (!auth) {
    throw new Error('useAuth must be used within AuthProvider.')
  }

  return auth
}
