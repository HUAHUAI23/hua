import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { MoguInviteCodeSchema } from '@mina/contracts/schemas/mogu-referral'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { getMoguUserInvite, moguPortalQueryKey, moguUserQueryKey, saveMoguUserInvite } from '../../../lib/mogu-referral.client'
import { DetailSection } from './AdminDetailSheet'

export function AdminUserMoguInvite({ userId }: { userId: string }) {
  const m = useMessages()
  const query = useQuery({ queryKey: moguUserQueryKey(userId), queryFn: () => getMoguUserInvite(userId) })
  return <DetailSection title={m.mogu_user_invite_title()}>
    <p className="m-0 text-xs leading-5 text-muted-foreground">{m.mogu_user_invite_hint()}</p>
    {query.data ? <UserInviteForm key={`${userId}:${query.data.inviteCode}`} userId={userId} savedCode={query.data.inviteCode} /> : null}
    {query.isPending ? <Loader2 role="status" aria-label={m.ai_credentials_loading()} className="size-4 animate-spin text-muted-foreground" /> : null}
    {query.isError ? <div role="alert" className="grid justify-items-start gap-2"><p className="m-0 text-xs text-destructive">{getErrorMessage(query.error)}</p><Button variant="outline" onClick={() => void query.refetch()}>{m.settings_retry()}</Button></div> : null}
  </DetailSection>
}

function UserInviteForm({ userId, savedCode }: { userId: string; savedCode: string }) {
  const m = useMessages()
  const client = useQueryClient()
  const [inviteCode, setInviteCode] = useState(savedCode)
  const valid = MoguInviteCodeSchema.safeParse(inviteCode).success
  const mutation = useMutation({
    mutationFn: () => saveMoguUserInvite(userId, { inviteCode }),
    onSuccess: async result => {
      client.setQueryData(moguUserQueryKey(userId), result)
      await client.invalidateQueries({ queryKey: moguPortalQueryKey })
      toast.success(m.settings_saved())
    },
  })
  return <form className="grid gap-2" onSubmit={event => { event.preventDefault(); if (valid) mutation.mutate() }}>
    <div className="flex items-center gap-2">
      <Input aria-label={m.mogu_user_invite_title()} placeholder={m.mogu_invite_optional()} maxLength={128} autoCapitalize="none" spellCheck={false}
        className="h-8 min-w-0 flex-1 font-mono" disabled={mutation.isPending} value={inviteCode} onChange={event => setInviteCode(event.target.value)} />
      <Button type="submit" disabled={mutation.isPending || !valid || inviteCode.trim() === savedCode}>
        {mutation.isPending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}{m.settings_save()}
      </Button>
    </div>
    {!valid ? <p role="alert" className="m-0 text-xs text-destructive">{m.mogu_invite_invalid()}</p> : null}
    {mutation.isError ? <p role="alert" className="m-0 text-xs text-destructive">{getErrorMessage(mutation.error)}</p> : null}
  </form>
}
