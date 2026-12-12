import type { SubmitEvent } from 'react'
import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTheme } from 'next-themes'
import type { ThemePreference } from '@mina/contracts/modules/accounts'
import type { MinaLocale } from '@mina/i18n'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@mina/ui/components/select'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useAuth } from '../../auth/components/auth-provider'
import { updateAccountPreferences } from '../api/account.client'
import { accountKeys } from '../api/account-keys'
import { isThemeOption, themeOptions } from '../../../app/theme'
import { AccountPageShell } from './account-page-shell'

const localeLabels: Record<MinaLocale, string> = {
  en: 'English',
  'zh-Hans': '简体中文',
}

const locales: MinaLocale[] = ['en', 'zh-Hans']

export function SettingsPanel() {
  const { locale, messages: m, setLocale } = useI18n()
  const queryClient = useQueryClient()
  const { updateAuthenticatedUser, user } = useAuth()
  const [selectedLocale, setSelectedLocale] = useState<MinaLocale>(locale)
  const [lastSavedLocale, setLastSavedLocale] = useState<MinaLocale>(locale)
  const { theme, setTheme } = useTheme()
  const selectedTheme: ThemePreference = isThemeOption(theme) ? theme : 'system'
  // An account that never saved a theme is following the system.
  const savedTheme: ThemePreference = user?.preferredTheme ?? 'system'
  const dirty = selectedLocale !== lastSavedLocale || selectedTheme !== savedTheme
  const themeLabels: Record<ThemePreference, string> = {
    light: m.account_settings_theme_light(),
    dark: m.account_settings_theme_dark(),
    system: m.account_settings_theme_system(),
  }

  useEffect(() => {
    setSelectedLocale(locale)
  }, [locale])

  const mutation = useMutation({
    mutationFn: updateAccountPreferences,
    onSuccess: (response) => {
      updateAuthenticatedUser(response.user)
      queryClient.setQueryData(accountKeys.profile(), response)
      if (response.user.preferredLocale) {
        setLastSavedLocale(response.user.preferredLocale)
        setLocale(response.user.preferredLocale)
      }
    },
    onError: () => {
      setLocale(lastSavedLocale)
      setSelectedLocale(lastSavedLocale)
      setTheme(savedTheme)
    },
  })

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!dirty) {
      return
    }
    mutation.mutate({ preferredLocale: selectedLocale, preferredTheme: selectedTheme })
  }

  const handleLocaleChange = (nextLocale: MinaLocale) => {
    setSelectedLocale(nextLocale)
    setLocale(nextLocale)
  }

  return (
    <AccountPageShell description={m.account_settings_description()} title={m.account_settings_title()}>
      <section className="grid w-full max-w-3xl gap-5">
        <header>
          <h1 className="m-0 text-base font-semibold tracking-tight text-foreground">{m.account_settings_title()}</h1>
          <p className="mt-2 mb-0 text-sm leading-6 text-muted-foreground">{m.account_settings_description()}</p>
        </header>


        <form className="grid gap-5 border-t border-border bg-background pt-5" onSubmit={handleSubmit}>
          <h2 className="m-0 text-base font-semibold">{m.account_settings_preferences()}</h2>
          <div className="grid gap-2">
            <span className="text-sm font-normal text-foreground">{m.account_settings_language_label()}</span>
            <Select
              disabled={mutation.isPending}
              onValueChange={(value) => handleLocaleChange(value as MinaLocale)}
              value={selectedLocale}
            >
              <SelectTrigger aria-label={m.account_settings_language_label()} className="h-8 w-full rounded-md bg-muted shadow-none">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start" className="w-[var(--radix-select-trigger-width)] p-1" position="popper">
                {locales.map((option) => (
                  <SelectItem className="text-sm" key={option} value={option}>
                    {localeLabels[option]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-2">
            <span className="text-sm font-normal text-foreground">{m.account_settings_theme_label()}</span>
            {/* Previews at once, like the language; saving makes it follow the account to other devices. */}
            <Select disabled={mutation.isPending} onValueChange={(value) => setTheme(value)} value={selectedTheme}>
              <SelectTrigger aria-label={m.account_settings_theme_label()} className="h-8 w-full rounded-md bg-muted shadow-none">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start" className="w-[var(--radix-select-trigger-width)] p-1" position="popper">
                {themeOptions.map((option) => (
                  <SelectItem className="text-sm" key={option} value={option}>
                    {themeLabels[option]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {mutation.isSuccess ? <p className="m-0 text-sm text-success" role="status">{m.settings_saved()}</p> : null}
          {mutation.isError ? (
            <p className="m-0 rounded-md bg-destructive/10 p-3 text-sm font-normal text-destructive">
              {getErrorMessage(mutation.error)}
            </p>
          ) : null}

          <button
            className="h-8 justify-self-end rounded-md bg-foreground px-5 text-sm font-medium text-background transition-colors hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-45"
            disabled={mutation.isPending || !dirty}
            type="submit"
          >
            {mutation.isPending ? m.account_saving() : m.account_settings_save_button()}
          </button>
        </form>
      </section>
    </AccountPageShell>
  )
}
