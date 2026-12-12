import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { INVITE_CODE_PATTERN, normalizeInviteCode, type InvitationChannel, type PublicInvite } from '@mina/contracts/modules/growth'
import { Check, Loader2, Plus, X } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { getPublicInvite } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'

type InviteCodeStatus = 'empty' | 'incomplete' | 'checking' | 'valid' | 'invalid' | 'unchecked'

export interface InviteCodeState {
  value: string
  open: boolean
  status: InviteCodeStatus
  invite?: PublicInvite | undefined
  /** What to send with the registration: a code that resolved, or one we could not check. */
  code?: string | undefined
  channel: InvitationChannel
  /** A half-typed or unknown code: sign-up waits until it is fixed or cleared. */
  blocked: boolean
  change(value: string): void
  expand(): void
  clear(): void
}

/**
 * The invitation code a visitor signs up with. A link pre-fills it; anyone can type one.
 * The code is looked up as soon as it is complete, so a typo shows before submitting, not
 * after an account was created without the invitation.
 */
export function useInviteCode(fromLink: string | undefined): InviteCodeState {
  const [value, setValue] = useState(fromLink ?? '')
  const [open, setOpen] = useState(Boolean(fromLink))
  const [edited, setEdited] = useState(false)
  const normalized = normalizeInviteCode(value)
  const complete = INVITE_CODE_PATTERN.test(normalized)
  const lookup = useQuery({
    queryKey: growthKeys.publicInvite(normalized),
    queryFn: () => getPublicInvite(normalized),
    enabled: complete,
    staleTime: 5 * 60_000,
    retry: false,
  })
  const status: InviteCodeStatus = !normalized ? 'empty'
    : !complete ? 'incomplete'
      : lookup.isPending ? 'checking'
        // A lookup that failed (offline, throttled) never blocks sign-up: the server checks again.
        : lookup.isError ? 'unchecked'
          : lookup.data.valid ? 'valid' : 'invalid'
  return {
    value,
    open,
    status,
    invite: lookup.data,
    ...(status === 'valid' || status === 'unchecked' ? { code: normalized } : {}),
    channel: fromLink && !edited && normalized === normalizeInviteCode(fromLink) ? 'link' : 'code',
    blocked: status === 'incomplete' || status === 'checking' || status === 'invalid',
    change: next => { setValue(next.toUpperCase()); setEdited(true) },
    expand: () => setOpen(true),
    clear: () => { setValue(''); setEdited(true) },
  }
}

/** Collapsed to one quiet action until someone has a code; expanded when a link brought one. */
export function InviteCodeField({ state, inputClassName }: { state: InviteCodeState; inputClassName: string }) {
  const m = useMessages()
  const id = useId()
  const [touched, setTouched] = useState(false)
  if (!state.open) {
    return <Button type="button" variant="ghost" size="sm" className="-ml-2.5 justify-self-start text-muted-foreground" onClick={state.expand}>
      <Plus aria-hidden="true" />{m.auth_invite_code_add()}
    </Button>
  }
  const message = state.status === 'checking' ? m.auth_invite_code_checking()
    : state.status === 'valid' ? m.auth_invite_code_valid()
      : state.status === 'invalid' ? m.auth_invite_code_invalid()
        : state.status === 'unchecked' ? m.auth_invite_code_unchecked()
          : state.status === 'incomplete' && touched ? m.auth_invite_code_incomplete() : undefined
  const invalid = state.status === 'invalid' || (state.status === 'incomplete' && touched)
  return <div className="grid gap-2">
    <Label className="text-xs font-medium text-foreground-secondary" htmlFor={id}>{m.auth_invite_code_label()}</Label>
    <div className="relative">
      <Input id={id} autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12}
        // Focus only when the visitor asked for the field, never when a link pre-filled it.
        autoFocus={!state.value}
        aria-invalid={invalid || undefined} aria-describedby={message ? `${id}-status` : undefined}
        className={cn(inputClassName, 'pr-11 font-mono tracking-[0.18em] placeholder:font-sans placeholder:tracking-normal')}
        placeholder={m.auth_invite_code_placeholder()} value={state.value}
        onBlur={() => setTouched(true)} onChange={event => { setTouched(false); state.change(event.target.value) }} />
      {state.value ? <Button type="button" variant="ghost" size="icon-sm" aria-label={m.auth_invite_code_clear()}
        className="absolute inset-y-0 right-2 my-auto text-muted-foreground" onClick={() => { state.clear(); setTouched(false) }}>
        <X aria-hidden="true" />
      </Button> : null}
    </div>
    {/* One reserved line, so the submit button never jumps as the code resolves. */}
    <p id={`${id}-status`} role="status" aria-live="polite"
      className={cn('m-0 flex min-h-5 items-center gap-1.5 text-xs leading-5',
        invalid ? 'text-destructive' : state.status === 'valid' ? 'text-foreground-secondary' : 'text-muted-foreground')}>
      {state.status === 'checking' ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
      {state.status === 'valid' ? <Check aria-hidden="true" className="size-3.5 text-success" /> : null}
      {message}
    </p>
  </div>
}
