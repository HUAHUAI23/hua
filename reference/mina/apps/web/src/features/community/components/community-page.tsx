import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { PublicCommunityChannel } from '@mina/contracts/modules/community'
import { Check, Copy, Download, Loader2, UsersRound } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@mina/ui/components/empty'
import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'

import { BrandWordmark } from '../../../app/brand-wordmark'
import { useI18n } from '../../../app/i18n-provider'
import { LocaleSwitcher } from '../../../app/locale-switcher'
import { MediaImage } from '../../../components/media/MediaImage'
import { getErrorMessage } from '../../../lib/http'
import { communityImageUrl, communityKeys, getCommunity } from '../api/community.client'
import { channelLabel, CommunityQrTile } from './community-qr-tile'

const pageWidth = 'mx-auto w-full max-w-5xl px-6 max-md:px-4'

/**
 * The community page, opened in its own tab and open to anyone. It is one of the product's public
 * pages, so it shares the home page's editorial rhythm: a kicker between hairlines, a headline,
 * then the cinematic production wall as the stage — here the codes are pinned to it like call
 * sheets on a set. Each card holds only what scanning needs.
 */
export function CommunityPage() {
  const { messages: m } = useI18n()
  const community = useQuery({ queryKey: communityKeys.public(), queryFn: getCommunity })
  const channels = community.data?.channels ?? []
  return <main className="min-h-dvh bg-background text-foreground">
    <header className={cn(pageWidth, 'flex h-16 items-center justify-between gap-6')}>
      <Link to="/" className="inline-flex rounded-sm text-foreground transition-colors hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
        <BrandWordmark />
      </Link>
      <LocaleSwitcher className="[&>svg]:hidden" compact />
    </header>

    <section className={cn(pageWidth, 'pt-14 pb-16 text-center max-md:pt-8 max-md:pb-10')}>
      <div className="mx-auto flex max-w-xs items-center gap-4">
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
        <p className="m-0 text-micro font-medium tracking-[0.14em] text-muted-foreground">{m.community_kicker()}</p>
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
      </div>
      <h1 className="m-0 mt-6 text-5xl leading-tight font-medium tracking-tight text-balance text-foreground max-lg:text-4xl max-md:text-3xl">{m.community_title()}</h1>
      <p className="mx-auto mt-5 mb-0 max-w-xl text-base leading-7 text-balance text-muted-foreground max-md:text-sm max-md:leading-6">{m.community_subtitle()}</p>

      <Stage>
        {community.isPending ? <Cards><CardSkeleton /><CardSkeleton /></Cards> : null}
        {community.isError ? <StageNotice>
          <Empty className="p-0">
            <EmptyHeader><EmptyTitle>{m.community_load_failed()}</EmptyTitle><EmptyDescription>{getErrorMessage(community.error)}</EmptyDescription></EmptyHeader>
            <EmptyContent><Button size="sm" variant="outline" onClick={() => void community.refetch()}>{m.community_retry()}</Button></EmptyContent>
          </Empty>
        </StageNotice> : null}
        {community.data && !channels.length ? <StageNotice>
          <Empty className="p-0">
            <EmptyHeader>
              <EmptyMedia variant="icon"><UsersRound aria-hidden="true" /></EmptyMedia>
              <EmptyTitle>{m.community_empty_title()}</EmptyTitle>
              <EmptyDescription>{m.community_empty_description()}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </StageNotice> : null}
        {channels.length ? <Cards>{channels.map(channel => <ChannelCard key={channel.kind} channel={channel} />)}</Cards> : null}
      </Stage>

      {channels.length ? <p className="mx-auto mt-6 mb-0 max-w-md text-xs leading-5 text-muted-foreground">{m.community_footnote()}</p> : null}
    </section>
  </main>
}

/** The production wall, dimmed: a fixed near-black ground, so it reads the same in both themes. */
function Stage({ children }: { children: ReactNode }) {
  return <div className="relative isolate mt-12 overflow-hidden rounded-3xl bg-media-viewer px-10 py-12 text-left max-md:mt-8 max-md:px-4 max-md:py-6">
    <img alt="" aria-hidden="true" className="absolute inset-0 -z-20 size-full object-cover" decoding="async" src="/images/mina-cinematic-wall.webp" />
    <div aria-hidden="true" className="absolute inset-0 -z-10 bg-media-viewer/60" />
    {children}
  </div>
}

function Cards({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-stretch justify-center gap-6 max-md:gap-4">{children}</div>
}

function StageNotice({ children }: { children: ReactNode }) {
  return <div className="mx-auto w-full max-w-sm rounded-xl border border-border bg-background px-6 py-8 shadow-floating">{children}</div>
}

const cardClassName = 'flex w-full flex-col gap-4 rounded-xl border border-border bg-background p-5 shadow-floating sm:w-80'

function ChannelCard({ channel }: { channel: PublicCommunityChannel }) {
  const { messages: m } = useI18n()
  const label = channelLabel(m, channel.kind)
  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  const imageUrl = channel.imageUrl ? communityImageUrl(channel.imageUrl) : undefined

  // A phone cannot scan its own screen: the code is saved to the album and scanned from there.
  const save = async () => {
    if (!imageUrl) return
    setSaving(true)
    try {
      const response = await fetch(imageUrl)
      if (!response.ok) throw new Error(response.statusText)
      const url = URL.createObjectURL(await response.blob())
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `mina-${channel.kind === 'wechat_group' ? 'wechat' : 'douyin'}.png`
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setSaving(false)
    }
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(channel.handle)
      setCopied(true)
      toast.success(m.community_copied())
      window.setTimeout(() => setCopied(false), 1600)
    } catch (error) {
      toast.error(getErrorMessage(error))
    }
  }

  // A column: the save button sits at the foot, so both cards line up whatever is above it.
  return <article className={cardClassName} aria-label={label}>
    <h2 className="m-0 text-sm font-medium text-foreground">{label}</h2>
    {imageUrl
      ? <CommunityQrTile framed>
          <MediaImage source={{ type: 'url', url: imageUrl }} alt={m.community_qr_alt({ channel: label })} className="size-full object-contain"
            fallback={<span className="grid size-full place-items-center text-xs text-muted-foreground">{m.community_qr_unavailable()}</span>} />
        </CommunityQrTile>
      : <div className="grid aspect-square place-items-center rounded-md border border-dashed border-border bg-muted px-6 text-center text-sm leading-6 text-muted-foreground">
          {m.community_qr_expired()}
        </div>}
    {/* The line under the code says how to reach it: the Douyin ID to search, or which app scans the group code. */}
    {channel.kind === 'wechat_group' && imageUrl ? <p className="m-0 flex min-h-8 items-center text-sm text-muted-foreground">{m.community_wechat_scan()}</p> : null}
    {channel.handle ? <div className="flex min-h-8 items-center justify-between gap-3">
      <span className="min-w-0 truncate text-sm text-muted-foreground">
        {m.community_douyin_handle()}<span className="ml-1.5 text-foreground tabular-nums">{channel.handle}</span>
      </span>
      <Button size="sm" variant="ghost" className="text-muted-foreground hover:text-foreground" onClick={() => void copy()}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{m.community_copy()}
      </Button>
    </div> : null}
    {imageUrl ? <Button variant="outline" size="sm" className="mt-auto" disabled={saving} onClick={() => void save()}>
      {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />}{m.community_save_image()}
    </Button> : null}
  </article>
}

function CardSkeleton() {
  return <div className={cardClassName}>
    <Skeleton className="h-4 w-20" />
    <Skeleton className="aspect-square w-full" />
    <Skeleton className="h-8 w-full" />
  </div>
}
