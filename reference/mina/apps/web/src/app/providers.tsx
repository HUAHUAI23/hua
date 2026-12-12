import type { PropsWithChildren } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from 'next-themes'
import { TooltipProvider } from '@mina/ui/components/tooltip'

import { AuthProvider } from '../features/auth/components/auth-provider'
import { ClientModelRegistryProvider } from '../features/workflow-canvas/forms/registry/client-model-registry'
import { allClientModelSpecs } from '../features/workflow-canvas/forms/registry'
import { I18nProvider } from './i18n-provider'
import { createQueryClient } from './query-client'
import { AccountThemeSync } from './account-theme-sync'
import { AppUpdateNotifier } from './AppUpdateNotifier'
import { themeStorageKey } from './theme'
import { PlacedToaster } from './PlacedToaster'

const queryClient = createQueryClient()

export function AppProviders({ children }: PropsWithChildren) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" disableTransitionOnChange enableSystem storageKey={themeStorageKey}>
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <AuthProvider>
            <AccountThemeSync />
            <ClientModelRegistryProvider specs={allClientModelSpecs}>
              <TooltipProvider>{children}</TooltipProvider>
              <PlacedToaster />
              <AppUpdateNotifier />
            </ClientModelRegistryProvider>
          </AuthProvider>
        </I18nProvider>
      </QueryClientProvider>
    </ThemeProvider>
  )
}
