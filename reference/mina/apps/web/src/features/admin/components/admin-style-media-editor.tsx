import { useRef, type Dispatch, type SetStateAction } from 'react'
import { Check, ImagePlus, X } from 'lucide-react'
import type { StyleLibraryAdminInput } from '@mina/contracts/modules/style-library'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../app/i18n-provider'
import { StyleLibraryImage } from '../../../components/media/style-library-image'
import { usePasteFile } from '../../../lib/use-paste-file'

export function AdminStyleMediaEditor({ draft, setDraft, templateId, previewUrls, uploading, disabled = false, upload }: {
  draft: StyleLibraryAdminInput
  setDraft: Dispatch<SetStateAction<StyleLibraryAdminInput>>
  templateId?: string
  previewUrls: Record<string, string>
  uploading: boolean
  disabled?: boolean
  upload(file: File): Promise<void>
}) {
  const m = useMessages()
  const rootRef = useRef<HTMLElement | null>(null)
  const uploadInProgress = useRef(false)
  const seen = new Set<string>()
  const urls = [
    ...(draft.coverUrl?.trim() ? [{ url: draft.coverUrl.trim(), cover: true }] : []),
    ...(draft.previewUrls ?? []).map(url => ({ url: url.trim(), cover: false })),
  ].filter(({ url }) => { if (!url || seen.has(url)) return false; seen.add(url); return true })
  const count = draft.media.length + urls.length
  const chooseImage = (file: File) => {
    if (disabled || uploading || uploadInProgress.current || count >= 9 || !file.type.startsWith('image/')) return
    uploadInProgress.current = true
    void upload(file).finally(() => { uploadInProgress.current = false })
  }
  usePasteFile({
    areaRef: rootRef, enabled: !disabled && !uploading && count < 9, accept: file => file.type.startsWith('image/'), onFile: chooseImage, capture: true,
    extraAreas: () => [rootRef.current?.closest('[role="dialog"]')],
  })
  return <section ref={rootRef} className="grid gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{m.admin_style_library_images()}</span><span className="text-xs text-muted-foreground">{m.admin_style_library_image_count({ count })}</span></div>
    <p className="text-xs leading-5 text-muted-foreground">{m.admin_style_library_images_optional()}</p>
    {count < 9 ? <p className="m-0 text-xs leading-5 text-muted-foreground">{m.admin_style_library_paste_hint()}</p> : null}
    <label className="grid gap-1.5 text-xs font-medium">{m.admin_style_library_cover_url()}<Input type="url" placeholder="https://example.com/cover.jpg" value={draft.coverUrl ?? ''} onChange={event => {
      const value = event.target.value
      setDraft(current => ({ ...current, coverUrl: value, media: value.trim() ? current.media.map(item => ({ ...item, role: 'preview' })) : current.media }))
    }} /></label>
    <label className="grid gap-1.5 text-xs font-medium">{m.admin_style_library_preview_urls()}<Textarea className="min-h-20" placeholder="https://example.com/preview.jpg" value={(draft.previewUrls ?? []).join('\n')} onChange={event => setDraft(current => ({ ...current, previewUrls: event.target.value.split('\n') }))} /></label>
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
      {draft.media.map((media, index) => <div key={media.mediaObjectId} className="group relative aspect-[4/3] overflow-hidden rounded-sm bg-muted">
        <StyleLibraryImage src={previewUrls[media.mediaObjectId] ?? (templateId ? `/api/style-library/admin/${templateId}/media/${media.mediaObjectId}` : undefined)} />
        <Button className="absolute bottom-1 left-1 h-6 px-1.5 text-xs" onClick={() => setDraft(current => ({ ...current, coverUrl: '', previewUrls: current.coverUrl?.trim() ? [...new Set([current.coverUrl.trim(), ...(current.previewUrls ?? [])])] : current.previewUrls, media: current.media.map((item, mediaIndex) => ({ ...item, role: mediaIndex === index ? 'cover' : 'preview' })) }))} size="xs" type="button" variant="secondary">{media.role === 'cover' ? <Check aria-hidden /> : m.admin_style_library_cover()}</Button>
        <Button aria-label={m.admin_style_library_remove_image()} className="absolute right-1 top-1" onClick={() => setDraft(current => ({ ...current, media: current.media.filter((_, mediaIndex) => mediaIndex !== index).map((item, order) => ({ ...item, sortOrder: order })) }))} size="icon-xs" variant="secondary"><X aria-hidden /></Button>
      </div>)}
      {urls.map(({ url, cover }) => <div key={url} className="relative aspect-[4/3] overflow-hidden rounded-sm bg-muted">
        <StyleLibraryImage src={/^https?:\/\//.test(url) ? url : undefined} />
        <span className="absolute bottom-1 left-1 rounded-sm bg-background/90 px-1.5 py-0.5 text-xs">{cover ? m.admin_style_library_cover() : m.admin_style_library_preview()}</span>
        <Button aria-label={m.admin_style_library_remove_image()} className="absolute right-1 top-1" onClick={() => setDraft(current => cover ? { ...current, coverUrl: '' } : { ...current, previewUrls: current.previewUrls?.filter(value => value.trim() !== url) })} size="icon-xs" variant="secondary"><X aria-hidden /></Button>
      </div>)}
      {count < 9 ? <label className="grid aspect-[4/3] cursor-pointer rounded-sm border border-dashed border-border bg-muted text-muted-foreground hover:bg-accent"><input aria-label={m.admin_style_library_upload()} className="sr-only" disabled={uploading || disabled} type="file" accept="image/*" onChange={event => { const file = event.target.files?.[0]; if (file) chooseImage(file); event.currentTarget.value = '' }} /><span className="grid place-items-center gap-1"><ImagePlus className="size-5" aria-hidden /><span className="text-xs">{m.admin_style_library_upload()}</span></span></label> : null}
    </div>
    {count > 9 ? <p role="alert" className="text-xs text-destructive">{m.api_error_style_library_media_limit()}</p> : null}
    {uploading ? <span className="text-xs text-muted-foreground">{m.admin_style_library_uploading()}</span> : null}
  </section>
}
