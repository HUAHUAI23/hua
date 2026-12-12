import type { ChangeEvent, SubmitEvent } from 'react'
import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Camera, Loader2 } from 'lucide-react'

import { Avatar, AvatarFallback } from '@mina/ui/components/avatar'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { MediaAvatarImage } from '../../../components/media/MediaAvatarImage'
import { useAuth } from '../../auth/components/auth-provider'
import {
  updateAccountProfile,
  uploadAccountAvatar,
} from '../api/account.client'
import { accountKeys } from '../api/account-keys'
import { useAccountProfile } from '../hooks/use-account-queries'
import { AccountPageShell } from './account-page-shell'

const initialsFromName = (value: string): string =>
  value
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('')
    .slice(0, 2) || 'M'

export function ProfilePanel() {
  const m = useMessages()
  const queryClient = useQueryClient()
  const { updateAuthenticatedUser, user: authUser } = useAuth()
  const profileQuery = useAccountProfile()
  const profile = profileQuery.data?.user ?? authUser
  const displayName = profile?.displayName ?? profile?.username ?? profile?.email ?? m.app_default_user()
  const [displayNameInput, setDisplayNameInput] = useState(displayName)

  useEffect(() => {
    setDisplayNameInput(displayName)
  }, [displayName])

  const profileMutation = useMutation({
    mutationFn: updateAccountProfile,
    onSuccess: (response) => {
      updateAuthenticatedUser(response.user)
      queryClient.setQueryData(accountKeys.profile(), response)
    },
  })

  const avatarMutation = useMutation({
    mutationFn: uploadAccountAvatar,
    onSuccess: (response) => {
      updateAuthenticatedUser(response.user)
      queryClient.setQueryData(accountKeys.profile(), response)
    },
  })

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const nextDisplayName = displayNameInput.trim()
    if (!nextDisplayName) {
      return
    }
    profileMutation.mutate({ displayName: nextDisplayName })
  }

  const handleAvatarChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) {
      avatarMutation.mutate(file)
    }
  }

  return (
    <AccountPageShell description={m.account_profile_description()} title={m.account_profile_title()}>
      <section className="grid w-full max-w-3xl gap-3">
        <header>
          <h1 className="m-0 text-base font-semibold tracking-tight text-foreground">{m.account_nav_profile()}</h1>
          <p className="mt-2 mb-0 text-sm leading-6 text-muted-foreground">{m.account_profile_description()}</p>
        </header>

        <div className="grid gap-5 border-t border-border bg-background pt-5">
          <div className="flex items-center gap-3">
            <div className="relative shrink-0">
              <Avatar className="size-12">
                {profile?.avatarUpdatedAt ? (
                  <MediaAvatarImage
                    alt=""
                    className="aspect-square size-full object-cover"
                    source={{ type: 'account_avatar', avatarUpdatedAt: profile.avatarUpdatedAt }}
                  />
                ) : null}
                <AvatarFallback className="bg-foreground text-base font-normal text-background">
                  {initialsFromName(displayName)}
                </AvatarFallback>
              </Avatar>
              <Label
                aria-label={m.account_profile_avatar_button()}
                className="absolute -right-1 -bottom-1 inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-border bg-surface-container-lowest text-foreground hover:bg-accent"
              >
                {avatarMutation.isPending ? <Loader2 aria-hidden="true" className="animate-spin" size={16} /> : <Camera aria-hidden="true" size={16} />}
                <input
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  disabled={avatarMutation.isPending}
                  onChange={handleAvatarChange}
                  type="file"
                />
              </Label>
            </div>
            <div className="min-w-0">
              <p className="m-0 truncate text-sm font-semibold">{displayName}</p>
              {profile?.username ? <p className="mt-1 mb-0 truncate text-sm text-muted-foreground">@{profile.username}</p> : null}
            </div>
          </div>

          {avatarMutation.isError ? (
            <p className="m-0 rounded-md bg-destructive/10 p-3 text-sm font-normal text-destructive">
              {getErrorMessage(avatarMutation.error)}
            </p>
          ) : null}

          <form className="grid gap-5" onSubmit={handleSubmit}>
            <label className="grid gap-2">
              <span className="text-sm font-normal text-foreground">{m.account_profile_display_name_label()}</span>
              <Input
                autoComplete="name"
                className="h-8 rounded-md bg-muted shadow-none"
                maxLength={120}
                minLength={1}
                onChange={(event) => setDisplayNameInput(event.target.value)}
                required
                value={displayNameInput}
              />
            </label>
            {profile?.email ? <label className="grid gap-2">
              <span className="text-sm font-normal text-foreground">{m.account_profile_email_label()}</span>
              <Input
                className="h-8 rounded-md bg-muted shadow-none disabled:opacity-100"
                disabled
                value={profile?.email ?? ''}
              />
            </label> : null}

            {profileMutation.isError ? (
              <p className="m-0 rounded-md bg-destructive/10 p-3 text-sm font-normal text-destructive">
                {getErrorMessage(profileMutation.error)}
              </p>
            ) : null}

            {profileMutation.isSuccess ? (
              <p className="m-0 rounded-md bg-muted px-3 py-2 text-caption text-foreground-secondary">
                {m.account_profile_saved()}
              </p>
            ) : null}

            <button
              className="h-8 justify-self-end rounded-md bg-foreground px-5 text-sm font-medium text-background transition-colors hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-45"
              disabled={profileMutation.isPending}
              type="submit"
            >
              {profileMutation.isPending ? m.account_saving() : m.account_save_changes()}
            </button>
          </form>
        </div>
      </section>
    </AccountPageShell>
  )
}
