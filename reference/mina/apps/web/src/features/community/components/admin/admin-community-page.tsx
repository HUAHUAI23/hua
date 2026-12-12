import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  AdminCommunityChannel,
  AdminCommunityView,
  CommunityChannelKind,
  CommunityCrop,
  CommunityValidity,
  SaveCommunityChannel,
} from '@mina/contracts/modules/community'
import { formatDate } from '@mina/i18n'
import { ArrowUpRight, Crop, ImageUp, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Switch } from '@mina/ui/components/switch'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../../app/i18n-provider'
import { DateTimeField } from '../../../../components/form/DateTimeField'
import { MediaImage } from '../../../../components/media/MediaImage'
import { SettingsRow, SettingsSection } from '../../../../components/settings/settings-rows'
import { getErrorMessage } from '../../../../lib/http'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { communityImageUrl, communityKeys, getAdminCommunity, getCommunitySource, saveAdminCommunity, uploadCommunityImage } from '../../api/community.client'
import { VALIDITY_PRESETS, validityStanding, type ValidityStanding } from '../../domain/validity'
import { channelLabel, CommunityQrTile } from '../community-qr-tile'
import { QrCropDialog, type QrCropResult } from './qr-crop-dialog'
import { useAdminAccess } from '../../../admin/hooks/use-admin-access'

type Settings = Pick<AdminCommunityChannel, 'kind' | 'enabled' | 'handle' | 'validity'>
/** A new cut waiting for Save: nothing is uploaded until then, so walking away leaves nothing behind. */
interface Pending {
  /** A newly chosen original; absent when the existing original was cut again. */
  original?: File
  crop: CommunityCrop
  qr: Blob
  previewUrl: string
}
interface CropSession { kind: CommunityChannelKind; source: Blob; initial?: CommunityCrop; original?: File }

/** The formats the cut dialog reads; a pasted screenshot is PNG. */
const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp']

/** The image on the clipboard, if any: text pastes go on to wherever they were headed. */
const pastedImage = (data: DataTransfer | null): File | undefined => {
  const item = [...(data?.items ?? [])].find(entry => entry.kind === 'file' && entry.type.startsWith('image/'))
  const file = item?.getAsFile()
  return file ? new File([file], file.name || `pasted.${file.type.split('/')[1] ?? 'png'}`, { type: file.type }) : undefined
}

const settingsOf = (view: AdminCommunityView): Settings[] => view.channels.map(({ kind, enabled, handle, validity }) => ({ kind, enabled, handle, validity }))

/**
 * The codes on the community page. Each channel is one card: its code with the way to replace or
 * re-cut it, how long it stays valid, and whether visitors see it. Changes apply on Save.
 */
export function AdminCommunityPage() {
  const { messages: m } = useI18n()
  const admin = useAdminAccess().operate
  const queryClient = useQueryClient()
  const view = useQuery({ queryKey: communityKeys.admin(), queryFn: getAdminCommunity, enabled: admin })
  const [settings, setSettings] = useState<Settings[]>()
  const [pending, setPending] = useState<Partial<Record<CommunityChannelKind, Pending>>>({})
  const [session, setSession] = useState<CropSession>()
  const [loadingSource, setLoadingSource] = useState<CommunityChannelKind>()
  useEffect(() => { if (view.data) setSettings(settingsOf(view.data)) }, [view.data])

  const clearPending = () => setPending(current => {
    for (const item of Object.values(current)) if (item) URL.revokeObjectURL(item.previewUrl)
    return {}
  })
  useEffect(() => () => clearPending(), [])

  // The channel a paste lands in: the one under the pointer or holding focus.
  const activeKind = useRef<CommunityChannelKind>(undefined)
  const openOriginal = (kind: CommunityChannelKind, file: File) => {
    if (!ACCEPTED_TYPES.includes(file.type)) { toast.error(m.community_admin_unsupported_image()); return }
    setSession({ kind, source: file, original: file })
  }
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (session || !settings) return
      const file = pastedImage(event.clipboardData)
      if (!file) return
      event.preventDefault()
      // Away from every channel, the first one still without a code is the obvious place.
      const kind = activeKind.current ?? settings.find(setting => !pending[setting.kind] && !view.data?.channels.find(channel => channel.kind === setting.kind)?.image)?.kind
      if (kind) openOriginal(kind, file)
      else toast.info(m.community_admin_paste_target())
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  })

  const save = useMutation({
    mutationFn: async () => {
      const channels: SaveCommunityChannel[] = []
      for (const setting of settings!) {
        const server = view.data!.channels.find(channel => channel.kind === setting.kind)
        const next = pending[setting.kind]
        let image: SaveCommunityChannel['image'] = server?.image
          ? { qrMediaObjectId: server.image.qr.mediaObjectId, sourceMediaObjectId: server.image.source.mediaObjectId, crop: server.image.crop }
          : null
        if (next) {
          const sourceMediaObjectId = next.original ? await uploadCommunityImage(next.original, next.original.name) : image!.sourceMediaObjectId
          image = { qrMediaObjectId: await uploadCommunityImage(next.qr, `community-${setting.kind}.png`), sourceMediaObjectId, crop: next.crop }
        }
        channels.push({ ...setting, handle: setting.handle.trim(), image })
      }
      return saveAdminCommunity({ channels, expectedRevision: view.data!.revision })
    },
    onSuccess: async next => {
      clearPending()
      queryClient.setQueryData(communityKeys.admin(), next)
      await queryClient.invalidateQueries({ queryKey: communityKeys.public() })
      toast.success(m.community_admin_saved())
    },
    onError: error => toast.error(getErrorMessage(error)),
  })

  const dirty = Boolean(settings && view.data && (Object.keys(pending).length || JSON.stringify(settings) !== JSON.stringify(settingsOf(view.data))))
  const update = (kind: CommunityChannelKind, patch: Partial<Settings>) =>
    setSettings(current => current?.map(item => item.kind === kind ? { ...item, ...patch } : item))
  const reset = () => { clearPending(); if (view.data) setSettings(settingsOf(view.data)) }

  const recut = async (kind: CommunityChannelKind) => {
    const waiting = pending[kind]
    if (waiting?.original) { setSession({ kind, source: waiting.original, initial: waiting.crop, original: waiting.original }); return }
    const server = view.data?.channels.find(channel => channel.kind === kind)?.image
    if (!server) return
    setLoadingSource(kind)
    try {
      setSession({ kind, source: await getCommunitySource(kind), initial: waiting?.crop ?? server.crop })
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setLoadingSource(undefined)
    }
  }
  const confirmCut = ({ crop, qr }: QrCropResult) => {
    if (!session) return
    const { kind, original } = session
    setPending(current => {
      if (current[kind]) URL.revokeObjectURL(current[kind]!.previewUrl)
      return { ...current, [kind]: { ...(original ? { original } : {}), crop, qr, previewUrl: URL.createObjectURL(qr) } }
    })
    // A channel getting its first code is meant to be shown.
    if (!view.data?.channels.find(channel => channel.kind === kind)?.image && !pending[kind]) update(kind, { enabled: true })
    setSession(undefined)
  }

  return <AdminPageShell access="operate" title={m.community_admin_title()} description={m.community_admin_description()}>
    {/* The page's one line and its way out share the content column, instead of a lone button far right. */}
    <header className="flex max-w-3xl flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-3">
      <p className="m-0 min-w-0 text-sm text-muted-foreground">{m.community_admin_description()}</p>
      <Button size="sm" variant="outline" asChild>
        <a href="/community" target="_blank" rel="noopener noreferrer">{m.community_admin_open_page()}<ArrowUpRight aria-hidden="true" /></a>
      </Button>
    </header>
    {view.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(view.error)}</p> : null}
    {view.isPending && admin ? <div className="grid max-w-3xl gap-6"><Skeleton className="h-64" /><Skeleton className="h-64" /></div> : null}
    {settings && view.data ? <div className="grid max-w-3xl gap-8 pb-4">
      {settings.map(setting => <ChannelSection key={setting.kind} setting={setting}
        server={view.data.channels.find(channel => channel.kind === setting.kind)}
        pending={pending[setting.kind]} loadingSource={loadingSource === setting.kind}
        onChange={patch => update(setting.kind, patch)}
        onChoose={file => openOriginal(setting.kind, file)}
        onActivate={() => { activeKind.current = setting.kind }}
        onRecut={() => void recut(setting.kind)} />)}
      <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t border-border bg-surface-container-lowest py-3">
        {dirty ? <span className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />{m.community_admin_unsaved()}</span> : null}
        <Button variant="ghost" disabled={!dirty || save.isPending} onClick={reset}>{m.community_admin_discard()}</Button>
        <Button disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.community_admin_save()}</Button>
      </div>
    </div> : null}
    <QrCropDialog source={session?.source} initial={session?.initial} onCancel={() => setSession(undefined)} onConfirm={confirmCut} />
  </AdminPageShell>
}

function ChannelSection({ setting, server, pending, loadingSource, onChange, onChoose, onActivate, onRecut }: {
  setting: Settings
  server: AdminCommunityChannel | undefined
  pending: Pending | undefined
  loadingSource: boolean
  onChange(patch: Partial<Settings>): void
  onChoose(file: File): void
  /** The pointer or focus came into this channel: a paste now lands here. */
  onActivate(): void
  onRecut(): void
}) {
  const { messages: m, locale } = useI18n()
  const fileRef = useRef<HTMLInputElement | null>(null)
  const label = channelLabel(m, setting.kind)
  const hasCode = Boolean(pending || server?.image)
  // A new original restarts the validity on Save; a new cut of the same original keeps it.
  const imageUpdatedAt = pending?.original ? new Date().toISOString() : server?.image?.updatedAt ?? null
  const standing = validityStanding(setting.validity, imageUpdatedAt, Date.now())
  const choose = () => fileRef.current?.click()
  const [dragging, setDragging] = useState(false)

  return <div onPointerEnter={onActivate} onFocusCapture={onActivate}><SettingsSection title={label}
    description={setting.kind === 'wechat_group' ? m.community_admin_wechat_hint() : m.community_admin_douyin_hint()}
    action={<label className="flex items-center gap-2 text-xs text-muted-foreground">
      {m.community_admin_shown()}
      <Switch aria-label={m.community_admin_shown_for({ channel: label })} checked={setting.enabled && hasCode} disabled={!hasCode}
        title={hasCode ? undefined : m.community_admin_needs_code()} onCheckedChange={enabled => onChange({ enabled })} />
    </label>}>
    <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-hidden="true"
      onChange={event => { const file = event.target.files?.[0]; if (file) onChoose(file); event.currentTarget.value = '' }} />
    {/* The code row also takes an image dropped onto it. */}
    <div className={cn('grid gap-4 px-4 py-4 transition-colors sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-center', dragging && 'bg-accent')}
      onDragOver={event => { if ([...event.dataTransfer.types].includes('Files')) { event.preventDefault(); setDragging(true) } }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
      onDrop={event => { event.preventDefault(); setDragging(false); const file = event.dataTransfer.files[0]; if (file) onChoose(file) }}>
      {hasCode
        ? <CommunityQrTile className="w-36">
            {pending
              ? <img src={pending.previewUrl} alt={m.community_qr_alt({ channel: label })} className="size-full object-contain" />
              : <MediaImage source={{ type: 'url', url: server?.qrUrl ? communityImageUrl(server.qrUrl) : '' }} alt={m.community_qr_alt({ channel: label })} className="size-full object-contain"
                  fallback={<span className="grid size-full place-items-center text-xs text-muted-foreground">{m.community_qr_unavailable()}</span>} />}
          </CommunityQrTile>
        // The empty slot is a second way in; the words sit on the button beside it.
        : <button type="button" onClick={choose} aria-label={m.community_admin_upload()} tabIndex={-1}
            className="grid aspect-square w-36 place-items-center rounded-md border border-dashed border-border bg-muted text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
            <ImageUp aria-hidden="true" className="size-5" />
          </button>}
      <div className="grid content-center gap-3">
        <StandingLine standing={standing} m={m} locale={locale} pending={Boolean(pending)} />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={choose}><ImageUp aria-hidden="true" />{hasCode ? m.community_admin_replace() : m.community_admin_upload()}</Button>
          {hasCode ? <Button size="sm" variant="ghost" disabled={loadingSource} onClick={onRecut}>
            {loadingSource ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Crop aria-hidden="true" />}{m.community_admin_recut()}
          </Button> : null}
        </div>
        <p className="m-0 text-xs text-muted-foreground">{m.community_admin_paste_hint()}</p>
      </div>
    </div>
    {setting.kind === 'douyin' ? <SettingsRow label={m.community_douyin_handle()} description={m.community_admin_handle_hint()}>
      <Input value={setting.handle} maxLength={40} inputMode="numeric" placeholder={m.community_admin_handle_placeholder()} className="h-8"
        aria-label={m.community_douyin_handle()} onChange={event => onChange({ handle: event.target.value })} />
    </SettingsRow> : null}
    <SettingsRow label={m.community_admin_validity()} description={m.community_admin_validity_hint()}>
      <ValidityField value={setting.validity} onChange={validity => onChange({ validity })} />
    </SettingsRow>
  </SettingsSection></div>
}

/** Where the code stands: how long it has left, in warning colour near the end. */
function StandingLine({ standing, m, locale, pending }: { standing: ValidityStanding; m: WebMessages; locale: Parameters<typeof formatDate>[1]; pending: boolean }) {
  const text = standing.state === 'none' ? m.community_admin_no_code()
    : standing.state === 'forever' ? m.community_admin_forever()
      : standing.state === 'expired' ? m.community_admin_expired()
        : m.community_admin_valid_until({ date: formatDate(standing.until, locale), days: standing.daysLeft })
  return <div className="grid gap-1">
    <p className={cn('m-0 text-sm', standing.state === 'expired' ? 'text-destructive' : standing.state === 'expiring' ? 'text-warning' : 'text-foreground-secondary')}>{text}</p>
    {standing.state === 'expiring' ? <p className="m-0 text-xs text-muted-foreground">{m.community_admin_expiring_hint()}</p> : null}
    {pending ? <p className="m-0 text-xs text-muted-foreground">{m.community_admin_pending_hint()}</p> : null}
  </div>
}

const segment = 'h-6 min-w-fit flex-1 px-2.5 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'
const pad = (value: number) => String(value).padStart(2, '0')
const toLocalInput = (iso: string) => { const date = new Date(iso); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}` }

/** How long a code lasts: the usual answers as one choice, a date for anything else. */
function ValidityField({ value, onChange }: { value: CommunityValidity; onChange(value: CommunityValidity): void }) {
  const { messages: m } = useI18n()
  const preset = value.kind === 'forever' ? 'forever' : value.kind === 'days' && VALIDITY_PRESETS.includes(value.days as never) ? String(value.days) : 'custom'
  return <div className="grid w-full gap-2">
    <ToggleGroup type="single" size="sm" aria-label={m.community_admin_validity()} className="w-full gap-0.5 rounded-md bg-muted p-0.5" value={preset}
      onValueChange={next => {
        if (!next) return
        if (next === 'forever') onChange({ kind: 'forever' })
        else if (next === 'custom') {
          const at = new Date(Date.now() + 14 * 86_400_000); at.setHours(23, 59, 0, 0)
          onChange({ kind: 'until', at: at.toISOString() })
        } else onChange({ kind: 'days', days: Number(next) })
      }}>
      {VALIDITY_PRESETS.map(days => <ToggleGroupItem key={days} value={String(days)} className={segment}>{m.community_admin_days({ count: days })}</ToggleGroupItem>)}
      <ToggleGroupItem value="forever" className={segment}>{m.community_admin_forever_short()}</ToggleGroupItem>
      <ToggleGroupItem value="custom" className={segment}>{m.form_preset_custom()}</ToggleGroupItem>
    </ToggleGroup>
    {preset === 'custom' ? <DateTimeField ariaLabel={m.community_admin_valid_until_label()} emptyLabel={m.community_admin_pick_date()}
      value={value.kind === 'until' ? toLocalInput(value.at) : ''}
      onChange={local => { if (local) onChange({ kind: 'until', at: new Date(local).toISOString() }) }} /> : null}
  </div>
}
