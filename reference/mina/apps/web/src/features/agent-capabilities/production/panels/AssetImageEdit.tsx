import { useRef, useState } from 'react'
import type { AssetScope, StoryAsset, StoryAssetVariant } from '@mina/contracts/modules/story-assets'
import { ImagePlus, ImageUp, Loader2, X } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { Textarea } from '@mina/ui/components/textarea'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { toast } from 'sonner'
import { useMessages } from '../../../../app/i18n-provider'
import { MediaImage } from '../../../../components/media/MediaImage'
import { mediaObjectContentUrl } from '../../../../lib/media-url'
import { getErrorMessage } from '../../../../lib/http'
import type { WorkspacePanelProps } from '../../../agent-session/domain/panel-registry'
import { storyAssetUploadOptions } from '../../../story-assets/domain/story-asset-upload'
import { uploadMediaObject } from '../../../workflow-canvas/api/media-mutations'
import { DirectAction } from './shared'

/** Pictures one edit takes; the tool and the chain hold the same ceiling. */
const MAX_PICTURES = 6

interface Picture { key: string; mediaObjectId?: string | undefined; current?: boolean; role: 'base' | 'reference'; note: string }

/**
 * Editing a state's image from pictures (docs/design/agent-plaza/12): the current image or
 * uploaded ones, each the base (edited) or a reference (lends what its note says), an instruction,
 * and whether the result replaces the main image. Runs the agent's edit_asset_image directly.
 */
export function AssetImageEdit({ current, variant, scope, onEstimate, onAct }: {
  current: StoryAsset['images'][number] | undefined; variant: StoryAssetVariant; scope: AssetScope
  onEstimate: WorkspacePanelProps['onEstimate']; onAct: WorkspacePanelProps['onAct']
}) {
  const m = useMessages()
  const fresh = (): Picture[] => current ? [{ key: current.refKey, current: true, mediaObjectId: current.mediaObjectId, role: 'base', note: '' }] : []
  const [open, setOpen] = useState(false)
  const [pictures, setPictures] = useState<Picture[]>(fresh)
  const [instruction, setInstruction] = useState('')
  const [resultPolicy, setPolicy] = useState<'primary' | 'additional' | 'candidate'>('candidate')
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const upload = async (files: File[]) => {
    const images = files.filter(file => file.type.startsWith('image/')).slice(0, MAX_PICTURES - pictures.length)
    if (!images.length) return
    setUploading(true)
    try {
      for (const file of images) {
        const media = await uploadMediaObject(file, storyAssetUploadOptions(scope))
        setPictures(list => [...list, { key: media.item.id, mediaObjectId: media.item.id, role: list.some(item => item.role === 'base') ? 'reference' : 'base', note: '' }])
      }
    } catch (error) { toast.error(getErrorMessage(error, m.agent_action_failed())) }
    finally { setUploading(false) }
  }
  const setRole = (key: string, role: 'base' | 'reference') => setPictures(list => list.map(item =>
    item.key === key ? { ...item, role } : role === 'base' && item.role === 'base' ? { ...item, role: 'reference' } : item))
  const action = {
    tool: 'edit_asset_image',
    args: {
      target: variant.refKey,
      pictures: pictures.map(picture => ({ from: picture.current ? 'asset_image' : 'media', ref: picture.current ? picture.key : picture.mediaObjectId, role: picture.role, ...(picture.note.trim() ? { note: picture.note.trim() } : {}) })),
      resultPolicy,
      request: instruction.trim(),
    },
  }
  const act: WorkspacePanelProps['onAct'] = async next => {
    const result = await onAct(next)
    if (result && result.status !== 'error') { setOpen(false); setPictures(fresh()); setInstruction(''); setPolicy('candidate') }
    return result
  }

  return <Popover open={open} onOpenChange={next => { setOpen(next); if (next) setPictures(fresh()) }}>
    <PopoverTrigger asChild><Button size="xs" variant="ghost"><ImageUp aria-hidden="true" />{m.agent_asset_edit()}</Button></PopoverTrigger>
    <PopoverContent align="end" className="grid max-h-[80dvh] w-96 max-w-[95vw] gap-3 overflow-y-auto p-3"
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
      onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void upload(Array.from(event.dataTransfer.files)) } }}>
      <div className="grid gap-2" aria-label={m.agent_asset_edit_pictures()} role="list">
        {pictures.map((picture, index) => (
          <div key={picture.key} role="listitem" className="flex items-start gap-2 rounded-md bg-muted/50 p-1.5">
            <span className="relative block size-14 flex-none overflow-hidden rounded bg-muted">
              {picture.mediaObjectId ? <MediaImage alt="" className="size-full object-cover"
                source={{ media: { mediaObjectId: picture.mediaObjectId, url: mediaObjectContentUrl(picture.mediaObjectId) }, type: 'media' }} /> : null}
              <span className="absolute left-0.5 top-0.5 rounded bg-background/90 px-1 text-[10px] font-medium leading-4">{m.agent_asset_edit_picture_index({ index: index + 1 })}</span>
            </span>
            <div className="grid min-w-0 flex-1 gap-1.5">
              <div className="flex items-center gap-1.5">
                <ToggleGroup type="single" size="sm" value={picture.role} aria-label={m.agent_asset_edit_role()}
                  onValueChange={value => { if (value === 'base' || value === 'reference') setRole(picture.key, value) }}>
                  <HoverTooltip label={m.agent_asset_edit_base_hint()}><ToggleGroupItem value="base" className="h-6 rounded-full px-2.5 text-xs">{m.agent_asset_edit_base()}</ToggleGroupItem></HoverTooltip>
                  <HoverTooltip label={m.agent_asset_edit_reference_hint()}><ToggleGroupItem value="reference" className="h-6 rounded-full px-2.5 text-xs">{m.agent_asset_edit_reference()}</ToggleGroupItem></HoverTooltip>
                </ToggleGroup>
                {picture.current ? <span className="truncate text-[11px] text-muted-foreground">{m.agent_asset_edit_current()}</span> : null}
                <Button size="icon-xs" variant="ghost" className="ml-auto" aria-label={m.agent_asset_edit_remove()}
                  onClick={() => setPictures(list => list.filter(item => item.key !== picture.key))}><X aria-hidden="true" /></Button>
              </div>
              {picture.role === 'reference' ? <Input value={picture.note} maxLength={400} aria-label={m.agent_asset_edit_note()} placeholder={m.agent_asset_edit_note()}
                className="h-7 text-xs" onChange={event => { const note = event.target.value; setPictures(list => list.map(item => item.key === picture.key ? { ...item, note } : item)) }} /> : null}
            </div>
          </div>
        ))}
        {pictures.length < MAX_PICTURES ? <>
          <input accept="image/*" className="hidden" multiple ref={fileRef} type="file"
            onChange={event => { void upload(Array.from(event.target.files ?? [])); event.target.value = '' }} />
          <Button size="sm" variant="outline" className="justify-start border-dashed" disabled={uploading} onClick={() => fileRef.current?.click()}>
            {uploading ? <Loader2 className="animate-spin" /> : <ImagePlus />}{m.agent_asset_edit_add()}
          </Button>
        </> : null}
      </div>
      <Textarea value={instruction} maxLength={4000} aria-label={m.agent_asset_edit_instruction()} placeholder={m.agent_asset_edit_instruction()}
        className="min-h-16 resize-none text-sm" onChange={event => setInstruction(event.target.value)} />
      <ToggleGroup type="single" size="sm" value={resultPolicy} aria-label={m.agent_asset_edit_output()}
        onValueChange={value => { if (value === 'primary' || value === 'additional' || value === 'candidate') setPolicy(value) }}>
        <ToggleGroupItem value="candidate">{m.agent_asset_edit_candidate()}</ToggleGroupItem>
        <ToggleGroupItem value="additional">{m.agent_asset_edit_additional()}</ToggleGroupItem>
        <ToggleGroupItem value="primary">{m.agent_asset_edit_replace()}</ToggleGroupItem>
      </ToggleGroup>
      <p className="m-0 text-xs text-muted-foreground">{m.agent_asset_edit_replace_hint()}</p>
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{m.common_cancel()}</Button>
        <DirectAction action={action} label={m.agent_asset_edit_run()} variant="default" onEstimate={onEstimate} onAct={act}
          disabled={!pictures.length || !instruction.trim() || uploading} />
      </div>
    </PopoverContent>
  </Popover>
}
