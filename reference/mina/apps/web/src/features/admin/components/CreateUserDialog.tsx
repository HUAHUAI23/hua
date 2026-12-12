import { SelectField } from '@mina/ui/components/select-field'
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { createAdminUser } from '../api/admin.client'
import { adminKeys } from '../api/admin-keys'

export function CreateUserDialog({ onCreated }: { onCreated(): void }) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const mutation = useMutation({ mutationFn: createAdminUser, gcTime: 0, onSuccess: async () => {
    await queryClient.invalidateQueries({ queryKey: adminKeys.users() })
    toast.success(m.admin_user_created()); mutation.reset(); setOpen(false); onCreated()
  } })
  return <Dialog open={open} onOpenChange={value => { if (!mutation.isPending) { setOpen(value); mutation.reset() } }}>
    <DialogTrigger asChild><Button size="sm"><Plus aria-hidden="true" />{m.admin_create_user()}</Button></DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-md sm:max-w-lg" showCloseButton={!mutation.isPending}>
      <DialogHeader><DialogTitle>{m.admin_create_user()}</DialogTitle><DialogDescription className="leading-6">{m.admin_create_user_hint()}</DialogDescription></DialogHeader>
      <form className="grid gap-5 pt-2" onSubmit={event => {
        event.preventDefault(); const data = new FormData(event.currentTarget)
        const email = String(data.get('email') || '').trim(); const displayName = String(data.get('displayName') || '').trim()
        mutation.mutate({ username: String(data.get('username')), password: String(data.get('password')), role: data.get('role') === 'admin' ? 'admin' : data.get('role') === 'operator' ? 'operator' : 'user', ...(email ? { email } : {}), ...(displayName ? { displayName } : {}) })
      }}>
        <fieldset disabled={mutation.isPending} className="grid min-w-0 gap-4">
          <label className="grid gap-2 text-sm">{m.admin_create_username()}<Input autoComplete="off" name="username" required minLength={3} maxLength={64} pattern="[a-zA-Z0-9_.-]+" className="h-8" placeholder="mina.user" /></label>
          <label className="grid gap-2 text-sm">{m.account_profile_display_name_label()}<Input name="displayName" maxLength={120} className="h-8" placeholder={m.settings_optional()} /></label>
          <label className="grid gap-2 text-sm">{m.account_profile_email_label()}<Input autoComplete="off" name="email" type="email" className="h-8" placeholder={m.settings_optional()} /><span className="text-xs leading-5 text-muted-foreground">{m.admin_create_email_hint()}</span></label>
          <label className="grid gap-2 text-sm">{m.admin_create_password()}<Input autoComplete="new-password" name="password" type="password" required minLength={8} maxLength={256} className="h-8" /><span className="text-xs leading-5 text-muted-foreground">{m.admin_create_password_hint()}</span></label>
          <label className="grid gap-2 text-sm">{m.admin_users_filter_role()}<SelectField
            name="role"
            defaultValue="user"
            className="h-8 rounded-md border border-transparent bg-muted hover:bg-accent px-3"
            aria-label={m.admin_users_filter_role()}
            options={[{ value: "user", label: m.admin_users_role_user() }, { value: "operator", label: m.admin_users_role_operator() }, { value: "admin", label: m.admin_users_role_admin() }]}
          /></label>
        </fieldset>
        {mutation.isError ? <p role="alert" className="m-0 rounded-md bg-destructive/5 p-3 text-sm text-destructive">{getErrorMessage(mutation.error)}</p> : null}
        <div className="flex justify-end gap-2 border-t border-border pt-4"><Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => setOpen(false)}>{m.settings_cancel()}</Button><Button type="submit" disabled={mutation.isPending}>{mutation.isPending ? m.account_saving() : m.admin_create_user()}</Button></div>
      </form>
    </DialogContent>
  </Dialog>
}
