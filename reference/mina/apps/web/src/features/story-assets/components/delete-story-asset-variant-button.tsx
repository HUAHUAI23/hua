import { useState } from 'react'
import { Button } from '@mina/ui/components/button'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'

/**
 * Deleting a state names everything it takes with it. Renders its own trigger
 * button, or — when `open` is supplied — only the confirmation, so a menu item
 * elsewhere can open it.
 */
export function DeleteStoryAssetVariantButton({ title, imageCount, pending, onDelete, open: controlledOpen, onOpenChange }: {
  title: string
  imageCount: number
  pending: boolean
  onDelete(): Promise<unknown>
  open?: boolean
  onOpenChange?(open: boolean): void
}) {
  const m = useMessages()
  const [ownOpen, setOwnOpen] = useState(false)
  const [error, setError] = useState<unknown>()
  const controlled = controlledOpen !== undefined
  const open = controlled ? controlledOpen : ownOpen
  const setOpen = (value: boolean) => {
    if (value) setError(undefined)
    if (controlled) onOpenChange?.(value)
    else setOwnOpen(value)
  }
  return <>
    {controlled ? null : <Button disabled={pending} onClick={() => setOpen(true)} size="xs" type="button" variant="ghost">{m.story_assets_variant_delete()}</Button>}
    <AlertDialog open={open} onOpenChange={value => { if (!pending) setOpen(value) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.story_assets_variant_delete()}</AlertDialogTitle>
          <AlertDialogDescription>{m.story_assets_variant_delete_scope({ name: title, count: imageCount })}</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p className="text-xs text-destructive" role="alert">{getErrorMessage(error, m.assets_mutation_failed())}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{m.series_studio_cancel()}</AlertDialogCancel>
          <Button disabled={pending} variant="destructive" onClick={async () => {
            try { await onDelete(); setOpen(false) } catch (cause) { setError(cause) }
          }}>{m.story_assets_variant_delete()}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}
