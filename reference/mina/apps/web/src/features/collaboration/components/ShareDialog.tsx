import { SelectField } from '@mina/ui/components/select-field'
import { useMemo, useState } from 'react'
import { Check, Copy, Link2, Loader2, Trash2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'

import type {
  CollaborationGrantRole,
  CollaborationResourceType,
} from '@mina/contracts/modules/collaboration'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { CollaboratorAvatar } from './CollaboratorAvatar'
import type { ResourceRef } from '../api/collaboration-client'
import {
  useCollaborators,
  useCreateInvite,
  useInvites,
  useRemoveCollaborator,
  useRevokeInvite,
  useUpdateCollaboratorRole,
} from '../api/use-collaboration'

const inviteUrl = (token: string): string => `${window.location.origin}/join/${token}`

export function ShareDialog({
  open,
  onOpenChange,
  resourceType,
  resourceId,
}: {
  open: boolean
  onOpenChange(open: boolean): void
  resourceType: CollaborationResourceType
  resourceId: string
}) {
  const { messages: m } = useI18n()
  const ref = useMemo<ResourceRef>(() => ({ resourceId, resourceType }), [resourceId, resourceType])

  const collaborators = useCollaborators(ref, open)
  const invites = useInvites(ref, open)
  const createInvite = useCreateInvite(ref)
  const revokeInvite = useRevokeInvite(ref)
  const updateRole = useUpdateCollaboratorRole(ref)
  const removeCollaborator = useRemoveCollaborator(ref)

  const [inviteRole, setInviteRole] = useState<CollaborationGrantRole>('viewer')
  const [createdToken, setCreatedToken] = useState<string | undefined>()
  const [copied, setCopied] = useState(false)

  const canManage = collaborators.data?.viewerRole === 'owner'
  const roleLabel = (role: 'owner' | 'editor' | 'viewer'): string =>
    role === 'owner' ? m.collaboration_role_owner() : role === 'editor' ? m.collaboration_role_editor() : m.collaboration_role_viewer()

  const handleCreate = async () => {
    try {
      const invite = await createInvite.mutateAsync({ role: inviteRole })
      setCreatedToken(invite.token)
      setCopied(false)
    } catch {
      // Surfaced through the mutation error state below.
    }
  }

  const handleCopy = async (token: string) => {
    await navigator.clipboard.writeText(inviteUrl(token))
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="bg-surface-container-lowest sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.collaboration_share_title()}</DialogTitle>
          <DialogDescription>{m.collaboration_share_description()}</DialogDescription>
        </DialogHeader>

        {canManage ? (
          <section className="grid gap-2">
            <span className="text-xs font-medium text-foreground-secondary">{m.collaboration_share_link_section()}</span>
            <div className="flex items-center gap-2">
              <SelectField
                className="w-32"
                onValueChange={(nextValue) => setInviteRole(nextValue as CollaborationGrantRole)}
                value={String(inviteRole)}
                options={[{ value: "viewer", label: m.collaboration_role_can_view() }, { value: "editor", label: m.collaboration_role_can_edit() }]}
              />
              <Button disabled={createInvite.isPending} onClick={handleCreate} type="button">
                {createInvite.isPending ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : <Link2 aria-hidden className="size-3.5" />}
                {m.collaboration_share_create_link()}
              </Button>
            </div>
            {createdToken ? (
              <div className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-surface-container-low px-2 py-1.5">
                <span className="min-w-0 flex-1 truncate text-xs text-foreground-secondary">{inviteUrl(createdToken)}</span>
                <Button className="shrink-0" onClick={() => handleCopy(createdToken)} size="sm" type="button" variant="ghost">
                  {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
                  {copied ? m.collaboration_share_copied() : m.collaboration_share_copy()}
                </Button>
              </div>
            ) : null}
            {createInvite.error ? (
              <p className="m-0 text-xs text-destructive">{getErrorMessage(createInvite.error)}</p>
            ) : null}

            {invites.data && invites.data.length > 0 ? (
              <div className="grid gap-1.5">
                <span className="text-xs font-medium text-foreground-secondary">{m.collaboration_share_active_links()}</span>
                {invites.data.map((invite) => (
                  <div className="flex items-center justify-between gap-2 text-xs" key={invite.id}>
                    <span className="text-foreground-secondary">
                      {roleLabel(invite.role)} ·{' '}
                      {invite.expiresAt ? m.collaboration_link_expires_in({ hours: hoursUntil(invite.expiresAt) }) : m.collaboration_link_expires_never()}
                    </span>
                    <Button
                      disabled={revokeInvite.isPending}
                      onClick={() => revokeInvite.mutate(invite.id)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      {m.collaboration_share_revoke()}
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}

        <section className="grid gap-2">
          <span className="text-xs font-medium text-foreground-secondary">{m.collaboration_collaborators_section()}</span>
          <ul className="m-0 grid list-none gap-1.5 p-0">
            {(collaborators.data?.collaborators ?? []).map((person) => (
              <li className="flex items-center justify-between gap-2" key={person.userId}>
                <span className="flex min-w-0 items-center gap-2">
                  <CollaboratorAvatar
                    avatarUpdatedAt={person.avatarUpdatedAt}
                    displayName={person.displayName}
                    resource={ref}
                    userId={person.userId}
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-foreground">{person.displayName}</span>
                    {person.source === 'inherited' ? (
                      <span className="text-xs text-foreground-secondary">{m.collaboration_source_via_project()}</span>
                    ) : null}
                  </span>
                </span>
                {canManage && person.source === 'direct' ? (
                  <span className="flex items-center gap-1">
                    <SelectField
                      className="w-28"
                      onValueChange={(nextValue) => updateRole.mutate({ role: nextValue as CollaborationGrantRole, userId: person.userId })}
                      value={String(person.role === 'owner' ? 'editor' : person.role)}
                      options={[{ value: "viewer", label: m.collaboration_role_can_view() }, { value: "editor", label: m.collaboration_role_can_edit() }]}
                    />
                    <Button
                      aria-label={m.collaboration_remove()}
                      onClick={() => removeCollaborator.mutate(person.userId)}
                      size="icon"
                      type="button"
                      variant="ghost"
                    >
                      <Trash2 aria-hidden className="size-3.5" />
                    </Button>
                  </span>
                ) : (
                  <span className="text-xs text-foreground-secondary">{roleLabel(person.role)}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      </DialogContent>
    </Dialog>
  )
}

const hoursUntil = (iso: string): number => Math.max(1, Math.round((Date.parse(iso) - Date.now()) / 3_600_000))
