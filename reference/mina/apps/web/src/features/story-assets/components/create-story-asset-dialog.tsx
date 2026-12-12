import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Loader2, Upload, X } from 'lucide-react'
import type { StoryAssetType } from '@mina/contracts/modules/story-assets'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { storyAssetTypeLabel } from '../domain/story-asset-presentation'

const assetTypes: StoryAssetType[] = ['character', 'scene', 'prop']

const firstDroppedImage = (event: DragEvent<HTMLElement>): File | undefined =>
  Array.from(event.dataTransfer.files).find((file) => file.type.startsWith('image/'))

export interface CreateStoryAssetInput {
  aliases: string[]
  assetType: StoryAssetType
  attributes: Record<string, never>
  description?: string
  name: string
}

/**
 * Naming an asset and, optionally, handing it its first reference image.
 *
 * Shared by the project board and the episode's asset rail: a character
 * someone types in during production is the same record the extraction chain
 * would have written, so it is made the same way in both places.
 */
export function CreateStoryAssetDialog({
  creating,
  error,
  onCreate,
  onOpenChange,
}: {
  creating: boolean
  error: Error | null
  onCreate(input: CreateStoryAssetInput, file: File | undefined): void
  onOpenChange(open: boolean): void
}) {
  const m = useMessages()
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const [assetType, setAssetType] = useState<StoryAssetType>('character')
  const [name, setName] = useState('')
  const [aliasesText, setAliasesText] = useState('')
  const [description, setDescription] = useState('')
  const [imageFile, setImageFile] = useState<File>()
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string>()

  useEffect(() => {
    if (!imageFile) {
      setImagePreviewUrl(undefined)
      return
    }
    const url = URL.createObjectURL(imageFile)
    setImagePreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [imageFile])

  const chooseImage = (file: File | undefined) => {
    if (!creating && file?.type.startsWith('image/')) {
      setImageFile(file)
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent aria-describedby={undefined} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
        onPaste={(event) => {
          const file = Array.from(event.clipboardData.files).find(file => file.type.startsWith('image/'))
          if (file) { event.preventDefault(); chooseImage(file) }
        }}>
        <DialogHeader>
          <DialogTitle>{m.story_assets_create()}</DialogTitle>
        </DialogHeader>
        <fieldset className="m-0 grid min-w-0 gap-3 border-0 p-0" disabled={creating}>
          <div className="flex gap-1.5" role="radiogroup">
            {assetTypes.map((type) => (
              <button
                aria-checked={assetType === type}
                className={assetType === type
                  ? 'rounded-md bg-background px-3 py-1 text-xs font-medium text-foreground'
                  : 'rounded-md px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-background hover:text-foreground'}
                key={type}
                onClick={() => setAssetType(type)}
                role="radio"
                type="button"
              >
                {storyAssetTypeLabel(m, type)}
              </button>
            ))}
          </div>
          <Input
            onChange={(event) => setName(event.target.value)}
            placeholder={m.story_assets_name_placeholder()}
            value={name}
          />
          <Input
            aria-label={m.story_assets_aliases()}
            onChange={(event) => setAliasesText(event.target.value)}
            placeholder={m.story_assets_aliases_placeholder()}
            value={aliasesText}
          />
          <Textarea
            className="min-h-20"
            onChange={(event) => setDescription(event.target.value)}
            placeholder={m.story_assets_description_placeholder()}
            value={description}
          />
          <input
            accept="image/*"
            className="hidden"
            onChange={(event) => {
              chooseImage(event.target.files?.[0])
              event.target.value = ''
            }}
            ref={imageInputRef}
            type="file"
          />
          <div
            className="grid min-h-28 place-items-center overflow-hidden rounded-md border border-dashed border-input bg-muted/30 p-2 text-center transition-colors hover:border-border"
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes('Files')) {
                event.preventDefault()
              }
            }}
            onDrop={(event) => {
              const file = firstDroppedImage(event)
              if (event.dataTransfer.files.length > 0) {
                event.preventDefault()
              }
              if (file) {
                chooseImage(file)
              }
            }}
          >
            {imagePreviewUrl ? (
              <div className="relative grid w-full place-items-center">
                <img alt={imageFile?.name ?? ''} className="max-h-44 max-w-full rounded-md object-contain" src={imagePreviewUrl} />
                <Button
                  aria-label={m.story_assets_remove()}
                  className="absolute right-1 top-1 bg-background/90"
                  onClick={() => setImageFile(undefined)}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            ) : (
              <button className="grid place-items-center gap-1.5 text-xs text-muted-foreground" onClick={() => imageInputRef.current?.click()} type="button">
                <span className="grid size-9 place-items-center rounded-md bg-background text-foreground-secondary shadow-sm">
                  <Upload aria-hidden="true" className="size-4" />
                </span>
                {m.story_assets_image_upload_hint()}
              </button>
            )}
          </div>
          {error ? <p className="m-0 text-xs text-destructive" role="alert">{getErrorMessage(error, m.assets_mutation_failed())}</p> : null}
          <Button
            disabled={!name.trim() || creating}
            onClick={() => {
              onCreate({
                aliases: aliasesText.split(/[,，\n]/u).map((alias) => alias.trim()).filter(Boolean),
                assetType,
                attributes: {},
                ...(description.trim() ? { description: description.trim() } : {}),
                name: name.trim(),
              }, imageFile)
            }}
            type="button"
          >
            {creating ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
            {m.story_assets_create_confirm()}
          </Button>
        </fieldset>
      </DialogContent>
    </Dialog>
  )
}
