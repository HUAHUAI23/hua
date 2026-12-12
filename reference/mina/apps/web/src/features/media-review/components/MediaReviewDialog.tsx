import { useState } from 'react'
import { ChevronDown, ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import {
  VOLCENGINE_REVIEW_DEFAULT_PROJECT,
  VOLCENGINE_REVIEW_DEFAULT_REGION,
  type MediaReviewBinding,
} from '@mina/contracts/modules/media-review'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { PasswordInput } from '@mina/ui/components/password-input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@mina/ui/components/select'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { ConnectionField } from '../../../components/settings/connection-fields'
import { getErrorMessage } from '../../../lib/http'
import type { MediaReviewScope } from '../api/media-review.client'
import { mediaReviewErrorText, mediaReviewStatusText } from '../domain/media-review-copy'
import { FailureDetail } from './FailureDetail'
import { useMediaReviewMutations } from '../hooks/use-media-review'

const ACCESS_KEY_URL = 'https://console.volcengine.com/iam/keymanage'
/** Regions where Ark's private asset library is offered. */
const REGIONS = [VOLCENGINE_REVIEW_DEFAULT_REGION] as const

/**
 * A connection's real-person registration settings (真人素材备案). Saving checks them at once —
 * keys, then the asset library — so the person leaves knowing whether real-person mode can run.
 * The fields are Volcengine's own; another channel gets its own form here when it gains a driver.
 */
export function MediaReviewDialog({ binding, connectionId, connectionName, onClose, scope }: {
  binding?: MediaReviewBinding
  connectionId: string
  connectionName: string
  onClose(): void
  scope: MediaReviewScope
}) {
  const m = useMessages()
  const mutations = useMediaReviewMutations(scope)
  const [current, setCurrent] = useState(binding)
  const [accessKeyId, setAccessKeyId] = useState('')
  const [secretAccessKey, setSecretAccessKey] = useState('')
  const [secretVisible, setSecretVisible] = useState(false)
  const [projectName, setProjectName] = useState(binding?.config.projectName ?? VOLCENGINE_REVIEW_DEFAULT_PROJECT)
  const [region, setRegion] = useState(binding?.config.region ?? VOLCENGINE_REVIEW_DEFAULT_REGION)
  const [groupId, setGroupId] = useState(binding?.config.groupId ?? '')
  const [advancedOpen, setAdvancedOpen] = useState(Boolean(binding?.config.groupId) || region !== VOLCENGINE_REVIEW_DEFAULT_REGION)
  const [error, setError] = useState('')
  const busy = mutations.save.isPending || mutations.check.isPending || mutations.remove.isPending
  const keepsSecret = Boolean(current) && !accessKeyId.trim() && !secretAccessKey.trim()

  const submit = async () => {
    setError('')
    if (!keepsSecret && (!accessKeyId.trim() || !secretAccessKey.trim())) {
      setError(m.media_review_secret_required_both())
      return
    }
    try {
      const saved = await mutations.save.mutateAsync({
        connectionId,
        binding: {
          upstream: 'volcengine',
          config: { region, projectName: projectName.trim() || VOLCENGINE_REVIEW_DEFAULT_PROJECT, ...(groupId.trim() ? { groupId: groupId.trim() } : {}) },
          ...(keepsSecret ? {} : { secret: { accessKeyId: accessKeyId.trim(), secretAccessKey: secretAccessKey.trim() } }),
        },
      })
      setCurrent(saved)
      setAccessKeyId(''); setSecretAccessKey('')
      if (saved.status === 'ready') {
        toast.success(m.media_review_ready_toast())
        onClose()
      }
    } catch (failure) {
      setError(getErrorMessage(failure))
    }
  }

  const recheck = async () => {
    setError('')
    try { setCurrent(await mutations.check.mutateAsync(connectionId)) } catch (failure) { setError(getErrorMessage(failure)) }
  }

  const turnOff = async () => {
    setError('')
    try {
      await mutations.remove.mutateAsync(connectionId)
      toast.success(m.media_review_removed_toast())
      onClose()
    } catch (failure) { setError(getErrorMessage(failure)) }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
      <DialogContent className="max-h-[90dvh] gap-0 overflow-y-auto rounded-md p-0 sm:max-w-[520px]" showCloseButton={!busy}>
        <DialogHeader className="px-5 pt-5 pb-4">
          <DialogTitle className="text-base">{m.media_review_title()}</DialogTitle>
          <DialogDescription className="leading-6">{m.media_review_hint()}</DialogDescription>
        </DialogHeader>
        <form onSubmit={event => { event.preventDefault(); void submit() }}>
          <fieldset disabled={busy} className="grid min-w-0 gap-5 border-t border-border px-5 py-4">
            <p className="m-0 truncate text-xs text-muted-foreground">{connectionName}</p>
            {current ? <ReviewState binding={current} checking={mutations.check.isPending} onRecheck={() => void recheck()} /> : null}
            <ConnectionField label={m.media_review_access_key_id()}>
              <Input
                autoCapitalize="none"
                autoComplete="off"
                className="h-8 font-mono text-sm"
                maxLength={256}
                onChange={event => setAccessKeyId(event.target.value)}
                placeholder={current?.keyPreview ?? 'AKLT…'}
                spellCheck={false}
                value={accessKeyId}
              />
            </ConnectionField>
            <ConnectionField label={m.media_review_secret_access_key()}>
              <PasswordInput
                autoCapitalize="none"
                autoComplete="new-password"
                className="h-8 font-mono text-sm"
                maxLength={256}
                onChange={event => setSecretAccessKey(event.target.value)}
                onVisibleChange={setSecretVisible}
                {...(current ? { placeholder: m.media_review_secret_keep() } : {})}
                spellCheck={false}
                toggleLabel={secretVisible ? m.auth_hide_password() : m.auth_show_password()}
                value={secretAccessKey}
                visible={secretVisible}
              />
              <span className="text-xs font-normal leading-5 text-muted-foreground">
                {m.media_review_keys_hint()}{' '}
                <a className="inline-flex items-center gap-0.5 text-primary hover:underline" href={ACCESS_KEY_URL} rel="noreferrer" target="_blank">
                  {m.media_review_keys_link()}<ExternalLink aria-hidden size={11} />
                </a>
              </span>
            </ConnectionField>
            <ConnectionField label={m.media_review_project()} hint={m.media_review_project_hint()}>
              <Input className="h-8 font-mono text-sm" maxLength={64} onChange={event => setProjectName(event.target.value)} placeholder={VOLCENGINE_REVIEW_DEFAULT_PROJECT} value={projectName} />
            </ConnectionField>
            <Collapsible className="border-t border-border pt-1" onOpenChange={setAdvancedOpen} open={advancedOpen}>
              <CollapsibleTrigger asChild>
                <Button className="h-8 w-full justify-start px-2 text-sm font-medium" type="button" variant="ghost">
                  {m.settings_advanced()}
                  <ChevronDown aria-hidden className={cn('ml-auto size-4 text-muted-foreground transition-transform', advancedOpen && 'rotate-180')} />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="grid gap-5 px-0.5 pt-3">
                <ConnectionField label={m.media_review_region()}>
                  <Select onValueChange={setRegion} value={region}>
                    <SelectTrigger aria-label={m.media_review_region()} className="h-8 w-full rounded-md bg-muted shadow-none"><SelectValue /></SelectTrigger>
                    <SelectContent align="start" className="w-[var(--radix-select-trigger-width)] p-1" position="popper">
                      {[...new Set<string>([...REGIONS, region])].filter(Boolean).map(value => (
                        <SelectItem className="text-sm" key={value} value={value}>
                          {value === VOLCENGINE_REVIEW_DEFAULT_REGION ? `${m.media_review_region_beijing()} · ${value}` : value}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </ConnectionField>
                <ConnectionField label={m.media_review_group()} hint={m.media_review_group_hint()}>
                  <Input className="h-8 font-mono text-sm" maxLength={128} onChange={event => setGroupId(event.target.value)} placeholder="group-…" value={groupId} />
                </ConnectionField>
              </CollapsibleContent>
            </Collapsible>
            {mutations.save.isPending ? (
              <p className="m-0 flex items-center gap-2 text-xs text-muted-foreground" role="status"><Loader2 aria-hidden className="size-3.5 animate-spin" />{m.media_review_steps()}</p>
            ) : null}
            {error ? <p className="m-0 rounded-md bg-destructive/5 p-3 text-sm leading-6 text-destructive" role="alert">{error}</p> : null}
          </fieldset>
          <div className="flex items-center gap-3 border-t border-border bg-background px-5 py-3">
            {current ? (
              <Button className="text-destructive hover:text-destructive" disabled={busy} onClick={() => void turnOff()} type="button" variant="ghost">
                {mutations.remove.isPending ? <Loader2 className="animate-spin" size={16} /> : null}{m.media_review_remove()}
              </Button>
            ) : null}
            <div className="ml-auto flex items-center gap-2">
              <Button disabled={busy} onClick={onClose} type="button" variant="outline">{m.settings_cancel()}</Button>
              <Button className="h-8 px-5" disabled={busy} type="submit">
                {mutations.save.isPending ? <Loader2 className="animate-spin" size={16} /> : null}{m.media_review_save()}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ReviewState({ binding, checking, onRecheck }: { binding: MediaReviewBinding; checking: boolean; onRecheck(): void }) {
  const m = useMessages()
  const ready = binding.status === 'ready'
  return (
    <div className="grid gap-1.5 rounded-md bg-muted px-3 py-2.5">
      <div className="flex items-center gap-2 text-sm">
        <span aria-hidden className={cn('size-2 shrink-0 rounded-full', ready ? 'bg-success' : binding.status === 'checking' ? 'bg-warning' : 'bg-destructive')} />
        <span className="font-medium">{mediaReviewStatusText(binding.status, m)}</span>
        {ready && binding.spaceLabel ? <span className="min-w-0 truncate text-xs text-muted-foreground">{m.media_review_space({ space: binding.spaceLabel })}</span> : null}
        <Button className="ml-auto h-7 px-2 text-xs" disabled={checking} onClick={onRecheck} type="button" variant="ghost">
          {checking ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : <RefreshCw aria-hidden className="size-3.5" />}{m.media_review_recheck()}
        </Button>
      </div>
      {!ready && binding.errorCode ? <FailureDetail binding={binding}>
        <p className="m-0 text-xs leading-5 text-destructive" role="alert">{mediaReviewErrorText(binding.errorCode, m)}</p>
      </FailureDetail> : null}
    </div>
  )
}
