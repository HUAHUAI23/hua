import { useEffect, useState } from 'react'
import type { PropsWithChildren } from 'react'
import { useLocation, useNavigate } from '@tanstack/react-router'

import { useAuth } from '../features/auth/components/auth-provider'
import { useRefreshAuthenticatedUser } from '../features/account/hooks/use-refresh-authenticated-user'
import { usePublicAiPlatformSettings } from '../features/account/hooks/use-ai-credentials'
import { resolveAccountAiNavigationPolicy } from '../features/account/domain/account-ai-navigation'
import { useAdminAccess } from '../features/admin/hooks/use-admin-access'
import { useCommunityNeedsAttention } from '../features/community/hooks/use-community'
import { useI18n } from './i18n-provider'
import { AccountNavigation, AdminNavigation, WorkspaceNavigation, QuickNavigationDialog } from './admin-navigation'
import { ImpersonationBanner } from './impersonation-banner'
import { SidebarAccountMenu } from './sidebar-account-menu'
import { forgetAgentReturn } from './agent-return'
import { rememberWorkspacePath } from './workspace-return'

const shellClassName = [
  // Reserve the flexible row even when ImpersonationBanner renders nothing.
  'row-start-2 grid min-h-0 w-screen overflow-hidden bg-background text-foreground',
  'lg:grid-cols-[15rem_minmax(0,1fr)] max-lg:grid-rows-[auto_minmax(0,1fr)]',
].join(' ')

const sidebarClassName = [
  'flex min-h-0 min-w-0 flex-col border-border bg-sidebar',
  'lg:border-r lg:px-3 lg:py-3',
  'max-lg:border-b max-lg:px-2 max-lg:py-2',
].join(' ')

const defaultPanelPath = '/projects'

const isAccountPath = (path: string): boolean => path === '/account' || path.startsWith('/account/')

const isAdminPath = (path: string): boolean => path === '/admin' || path.startsWith('/admin/')

/** The workspace rail remembers where it was, so admin and account can go back. */
const isPanelPath = (path: string): boolean => !isAccountPath(path) && !isAdminPath(path)

export function AppShell({ children }: PropsWithChildren) {
  const { messages: m } = useI18n()
  const { href, pathname } = useLocation()
  const navigate = useNavigate()
  const { logout, user } = useAuth()
  const accountMode = isAccountPath(pathname)
  const adminAccess = useAdminAccess()
  const adminMode = isAdminPath(pathname) && adminAccess.operate
  const platformSettingsQuery = usePublicAiPlatformSettings()
  const byokEnabled = platformSettingsQuery.data?.byokEnabled ?? false
  // Until the platform answers nothing paid is offered, so no entry appears and then vanishes.
  const accountAiNavigation = resolveAccountAiNavigationPolicy({
    byokEnabled,
    creditBillingEnabled: platformSettingsQuery.data?.creditBillingEnabled ?? false,
    ...(platformSettingsQuery.data?.creditsVisible !== undefined ? { creditsVisible: platformSettingsQuery.data.creditsVisible } : {}),
    growthEnabled: platformSettingsQuery.data?.growthEnabled === true,
    marketEnabled: platformSettingsQuery.data?.marketEnabled === true,
    ...(user?.role ? { role: user.role } : {}),
  })
  const showCommunity = platformSettingsQuery.data?.communityVisible === true
  const communityNeedsAttention = useCommunityNeedsAttention(adminMode)
  const [quickNavigationOpen, setQuickNavigationOpen] = useState(false)
  const [panelPath, setPanelPath] = useState(defaultPanelPath)
  useRefreshAuthenticatedUser()
  const displayName = user?.displayName || user?.username || user?.email || m.app_default_user()
  const initials = displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('')
    .slice(0, 2)
  const navLabel = accountMode
    ? m.account_nav_label()
    : adminMode ? m.admin_nav_label() : m.app_nav_label()
  const handleBackToPanel = () => {
    navigate({ href: panelPath })
  }
  const handleLogout = () => {
    logout()
    void navigate({
      search: { redirect: href },
      to: '/login',
    })
  }

  useEffect(() => {
    if (isPanelPath(pathname)) {
      setPanelPath(pathname)
      rememberWorkspacePath(pathname)
      // Browsing the workspace from its own pages ends the visit an agent session started.
      if (!pathname.startsWith('/agents')) forgetAgentReturn()
    }
  }, [pathname])

  return (
    // The banner is a row of the page rather than an overlay: a support session
    // has to stay visible while the workspace below it scrolls.
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-background">
      <ImpersonationBanner />
      <main className={shellClassName}>
      <aside aria-label={navLabel} className={sidebarClassName}>
        {adminMode ? <AdminNavigation m={m} access={adminAccess} alerts={{ community: communityNeedsAttention }} onBack={handleBackToPanel} onQuickJump={() => setQuickNavigationOpen(true)} pathname={pathname} />
          : accountMode ? <AccountNavigation m={m} onBack={handleBackToPanel} onQuickJump={() => setQuickNavigationOpen(true)} pathname={pathname} showBilling={accountAiNavigation.showBilling} showCredentials={accountAiNavigation.showCredentials} showGrowth={accountAiNavigation.showGrowth} showMarket={accountAiNavigation.showMarket} />
            : <WorkspaceNavigation m={m} pathname={pathname} access={adminAccess} showMarket={accountAiNavigation.showMarket} showCommunity={showCommunity} onQuickJump={() => setQuickNavigationOpen(true)} />}

        <SidebarAccountMenu user={user} displayName={displayName} initials={initials} policy={accountAiNavigation}
          byokEnabled={byokEnabled} onLogout={handleLogout} showUsage={!adminMode && !accountMode} />
      </aside>

      <QuickNavigationDialog m={m} access={adminAccess} showBilling={accountAiNavigation.showBilling} showCredentials={accountAiNavigation.showCredentials} showGrowth={accountAiNavigation.showGrowth} showMarket={accountAiNavigation.showMarket} showCommunity={showCommunity} open={quickNavigationOpen} onOpenChange={setQuickNavigationOpen} />
      <section className="min-h-0 min-w-0 overflow-hidden" aria-label={m.app_workspace_label()}>
        {children}
      </section>
      </main>
    </div>
  )
}
