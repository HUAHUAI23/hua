import { useEffect, useRef, useState, type RefObject } from 'react'
import type { MarketCover, MarketKind } from '@mina/contracts/modules/market'
import { ImageUp, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../../app/i18n-provider'
import { MediaImage } from '../../../../components/media/MediaImage'
import { getErrorMessage } from '../../../../lib/http'
import { usePasteFile } from '../../../../lib/use-paste-file'
import { uploadMediaObject } from '../../../workflow-canvas/api/media-mutations'
import {
  COVER_PALETTES,
  COVER_TEMPLATES,
  drawCover,
  readPalette,
  renderTemplateCover,
  renderUploadedCover,
  type CoverPaletteId,
  type CoverTemplateId,
} from '../../domain/cover-templates'
import { CoverFallback } from '../market-cover-card'

const segmentClassName = 'h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'
const isCoverImage = (file: File) => ['image/png', 'image/jpeg', 'image/webp'].includes(file.type)

/** Uploads both renditions as the seller's own market-cover images. */
const uploadPair = async (pair: { card: Blob; hero: Blob }) => {
  const [card, hero] = await Promise.all([
    uploadMediaObject(new File([pair.card], 'cover-card.webp', { type: 'image/webp' }), { purpose: 'market_cover', retention: 'library' }),
    uploadMediaObject(new File([pair.hero], 'cover-hero.webp', { type: 'image/webp' }), { purpose: 'market_cover', retention: 'library' }),
  ])
  return { cardMediaId: card.item.id, heroMediaId: hero.item.id }
}

/**
 * The cover: a template (the default, so every seller ends up with a good cover) or an image of
 * their own cropped to 3:2. Both are rendered in the browser into the two stored sizes.
 */
export function CoverEditor({ kind, cover, defaultTheme, onChange, pasteAreaRef }: { kind: MarketKind; cover: MarketCover | undefined; defaultTheme: string; onChange(cover: MarketCover): void | Promise<void>; pasteAreaRef?: RefObject<HTMLElement | null> }) {
  const { messages: m } = useI18n()
  const [mode, setMode] = useState<'template' | 'upload'>(cover && !cover.template ? 'upload' : 'template')
  const [template, setTemplate] = useState<CoverTemplateId>((cover?.template?.templateId as CoverTemplateId | undefined) ?? COVER_TEMPLATES[kind][0]!)
  const [palette, setPalette] = useState<CoverPaletteId>((cover?.template?.paletteId as CoverPaletteId | undefined) ?? (kind === 'script' ? 'paper' : 'night'))
  const [theme, setTheme] = useState(cover?.template?.theme ?? defaultTheme.slice(0, 24))
  const [file, setFile] = useState<File>()
  const [focus, setFocus] = useState({ x: 0.5, y: 0.5 })
  const [busy, setBusy] = useState(false)
  const preview = useRef<HTMLCanvasElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [fileUrl, setFileUrl] = useState<string>()
  const chooseImage = (next: File) => {
    if (busy || !isCoverImage(next)) return
    setMode('upload')
    setFile(next)
    setFocus({ x: 0.5, y: 0.5 })
  }
  usePasteFile({ areaRef: pasteAreaRef ?? rootRef, enabled: !busy, accept: isCoverImage, onFile: chooseImage, capture: true })

  useEffect(() => {
    if (mode !== 'template' || !preview.current) return
    const canvas = preview.current
    drawCover(canvas.getContext('2d')!, canvas.width, canvas.height, { template, palette: readPalette(palette), theme })
  }, [mode, template, palette, theme])

  useEffect(() => {
    if (!file) { setFileUrl(undefined); return }
    const url = URL.createObjectURL(file)
    setFileUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  const apply = async () => {
    setBusy(true)
    try {
      if (mode === 'template') {
        const ids = await uploadPair(await renderTemplateCover({ template, palette, theme }))
        await onChange({ ...ids, template: { templateId: template, paletteId: palette, theme } })
      } else if (file) {
        await onChange(await uploadPair(await renderUploadedCover(file, focus)))
      }
      toast.success(m.market_cover_saved())
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return <div ref={rootRef} className="grid gap-4">
    <ToggleGroup type="single" size="sm" aria-label={m.market_cover_mode()} value={mode} onValueChange={value => { if (value) setMode(value as 'template' | 'upload') }} className="w-fit gap-0.5 rounded-md bg-muted p-0.5">
      <ToggleGroupItem value="template" disabled={busy} className={segmentClassName}>{m.market_cover_template()}</ToggleGroupItem>
      <ToggleGroupItem value="upload" disabled={busy} className={segmentClassName}>{m.market_cover_upload()}</ToggleGroupItem>
    </ToggleGroup>

    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="aspect-[3/2] overflow-hidden rounded-md border border-border bg-muted">
        {mode === 'template'
          ? <canvas ref={preview} width={750} height={500} className="size-full" aria-label={m.market_cover_preview()} role="img" />
          : fileUrl
            ? <button type="button" disabled={busy} aria-label={m.market_cover_focus()} className="relative size-full cursor-crosshair overflow-hidden"
                onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setFocus({ x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height }) }}>
                <img src={fileUrl} alt="" className="size-full object-cover" style={{ objectPosition: `${focus.x * 100}% ${focus.y * 100}%` }} />
              </button>
            : cover ? <MediaImage source={{ type: 'media', media: { mediaObjectId: cover.heroMediaId, url: '' } }} alt="" className="size-full object-cover" fallback={<CoverFallback kind={kind} />} />
              : <CoverFallback kind={kind} />}
      </div>
      <div className="grid content-start gap-3">
        {mode === 'template' ? <>
          <div className="grid gap-1.5">
            <span className="text-xs text-muted-foreground">{m.market_cover_templates()}</span>
            <div className="grid grid-cols-3 gap-1.5">
              {COVER_TEMPLATES[kind].map(id => <TemplateThumb key={id} template={id} palette={palette} selected={template === id} onSelect={() => setTemplate(id)} />)}
            </div>
          </div>
          <div className="grid gap-1.5">
            <span className="text-xs text-muted-foreground">{m.market_cover_palettes()}</span>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={m.market_cover_palettes()}>
              {COVER_PALETTES.map(id => <button key={id} type="button" role="radio" aria-checked={palette === id} aria-label={id} onClick={() => setPalette(id)}
                className={cn('size-7 rounded-full border border-border focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none', palette === id && 'ring-2 ring-primary')}
                style={{ background: `var(--market-cover-${id}-ground)`, boxShadow: `inset 0 -8px 0 var(--market-cover-${id}-accent)` }} />)}
            </div>
          </div>
          <label className="grid gap-1.5">
            <span className="text-xs text-muted-foreground">{m.market_cover_theme()}</span>
            <Input value={theme} maxLength={24} onChange={event => setTheme(event.target.value)} className="h-8" />
          </label>
        </> : <label className="flex h-24 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-border bg-muted text-xs text-muted-foreground hover:bg-accent">
          <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} className="sr-only" onChange={event => { const next = event.target.files?.[0]; if (next) chooseImage(next); event.currentTarget.value = '' }} />
          <ImageUp aria-hidden="true" className="size-5" />{file ? file.name : m.market_cover_choose_file()}
        </label>}
        <p className="m-0 text-xs leading-5 text-muted-foreground">{m.market_cover_paste_hint()}</p>
        {mode === 'upload' && file ? <p className="m-0 text-xs leading-5 text-muted-foreground">{m.market_cover_focus_hint()}</p> : null}
        <Button disabled={busy || (mode === 'upload' && !file)} onClick={() => void apply()}>
          {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.market_cover_apply()}
        </Button>
      </div>
    </div>
  </div>
}

function TemplateThumb({ template, palette, selected, onSelect }: { template: CoverTemplateId; palette: CoverPaletteId; selected: boolean; onSelect(): void }) {
  const ref = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    const canvas = ref.current
    if (canvas) drawCover(canvas.getContext('2d')!, canvas.width, canvas.height, { template, palette: readPalette(palette), theme: '' })
  }, [template, palette])
  return <button type="button" aria-pressed={selected} aria-label={template} onClick={onSelect}
    className={cn('overflow-hidden rounded-sm border focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none', selected ? 'border-primary' : 'border-border hover:border-input')}>
    <canvas ref={ref} width={150} height={100} className="block aspect-[3/2] w-full" />
  </button>
}
