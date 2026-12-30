import { createRootRoute, Outlet, redirect, useMatches } from '@tanstack/react-router'

import { AppShell } from '../app/app-shell'
import { MembershipBlockNotifier } from '../features/growth/components/membership-block-notifier'
import { HelpAssistant } from '../features/product-help/components/HelpAssistant'
import { WorkspacePromotionsLayer } from '../features/workspace-promotions/components/workspace-promotions-layer'
import { readStoredAuthSession } from '../features/auth/auth-session'
import { loginPath, sanitizeAuthRedirectPath } from '../features/auth/redirect'

const isLoginPath = (pathname: string): boolean => pathname === loginPath
const isHomePath = (pathname: string): boolean => pathname === '/'
// The token is exchanged for a session here, so this entry cannot require one.
const isImpersonationPath = (path: string): boolean => /^\/impersonate\/[^/?#]+\/?(?:[?#].*)?$/.test(path)
// An invitation link is opened by someone without an account by definition.
const isInvitePath = (path: string): boolean => /^\/i\/[^/?#]+\/?$/.test(path)
// The community page is shared outside the product, so anyone may open it.
const isCommunityPath = (path: string): boolean => path === '/community'
const isPublicPath = (pathname: string): boolean => isHomePath(pathname) || isLoginPath(pathname) || isImpersonationPath(pathname) || isInvitePath(pathname) || isCommunityPath(pathname)

export const Route = createRootRoute({
  beforeLoad: ({ location }) => {
    const authenticated = Boolean(readStoredAuthSession())

    if (!authenticated && !isPublicPath(location.pathname)) {
      throw redirect({
        search: { redirect: location.href },
        to: loginPath,
      })
    }

    if (isLoginPath(location.pathname)) {
      const search = location.search as { redirect?: unknown }
      const destination = sanitizeAuthRedirectPath(typeof search.redirect === 'string' ? search.redirect : undefined)
      // Recover links previously sent through the password login guard as well.
      if (authenticated || isImpersonationPath(destination)) {
        throw redirect({ href: destination, replace: true })
      }
    }
  },
  component: RootLayout,
})

function RootLayout() {
  // Keep the layout aligned with the rendered outlet while the next route loads.
  // Using the pending location would remount the old token page and redeem twice.
  const pathname = useMatches({ select: (matches) => matches.at(-1)?.pathname.replace(/\/$/, '') || '/' })
  if (isPublicPath(pathname)) {
    return <Outlet />
  }

  // Full-bleed workbenches own the whole viewport: the canvas editor,
  // the series studio and free chat are workspaces, not pages inside
  // the app shell's navigation frame.
  const fullBleedRoute =
    (pathname.startsWith('/canvas/') && pathname.length > '/canvas/'.length) ||
    (pathname.startsWith('/studio/') && pathname.length > '/studio/'.length) ||
    (pathname.startsWith('/script/') && pathname !== '/script/methods') ||
    pathname === '/chat' || pathname.startsWith('/chat/') ||
    // An agent session is a workspace of its own; the plaza and an agent's start page stay in the shell.
    pathname.startsWith('/editroom/') || pathname.startsWith('/agents/s/')
  const route = <Outlet />

  // Membership refusals reach the full-bleed workbenches too, so the notifier sits above both.
  return <>
    <MembershipBlockNotifier />
    <WorkspacePromotionsLayer />
    {!pathname.startsWith('/editroom/')&&<HelpAssistant />}
    {fullBleedRoute ? route : <AppShell>{route}</AppShell>}
  </>
}
