import { useEffect, useEffectEvent } from 'react'
import { useTheme } from 'next-themes'

import { useAuth } from '../features/auth/components/auth-provider'
import { themeChromeColors } from './theme'

/**
 * Applies the account's saved theme whenever it arrives or changes: sign-in, a profile refresh, a
 * save on another device. An account that never saved one leaves the device's own choice alone.
 * It also keeps the browser's `theme-color` on the theme actually shown.
 */
export function AccountThemeSync() {
  const preferredTheme = useAuth().user?.preferredTheme
  const { resolvedTheme, setTheme } = useTheme()
  // `setTheme` changes identity with every theme change; depending on it would undo a preview the
  // user is making in settings. Only a new account value should apply.
  const applyAccountTheme = useEffectEvent((next: NonNullable<typeof preferredTheme>) => setTheme(next))

  useEffect(() => {
    if (preferredTheme) applyAccountTheme(preferredTheme)
  }, [preferredTheme])

  // The address bar and tab strip follow the theme in use, not only the system's.
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', resolvedTheme === 'dark' ? themeChromeColors.dark : themeChromeColors.light)
  }, [resolvedTheme])

  return null
}
