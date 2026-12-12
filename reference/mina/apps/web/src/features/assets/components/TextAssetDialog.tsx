import { Loader2 } from 'lucide-react'
import { useState } from 'react'
import type { AssetLibraryItemWithRelations, AssetSystemTagKey } from '@mina/contracts/modules/assets'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@mina/ui/components/select'
import { Textarea } from '@mina/ui/components/textarea'
import { useDialogReturnFocus } from '../../../hooks/use-dialog-return-focus'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useTextAssetEditor } from '../hooks/use-text-asset-editor'
import { AssetTagsEditor } from './AssetTagsEditor'

export function TextAssetDialog(props: {
  asset?: AssetLibraryItemWithRelations | undefined
  name?: string | undefined
  content?: string | undefined
  folderId?: string | undefined
  presetTag?: AssetSystemTagKey | undefined
  onClose(): void
}) {
  const onCloseAutoFocus = useDialogReturnFocus()
  const m = useMessages()
  const editor = useTextAssetEditor(props)
  const [creatingTag, setCreatingTag] = useState(false)
  const pending = editor.save.isPending || creatingTag
  const submit = () => {
    if (!editor.displayName.trim() || !editor.textContent.trim() || pending) return
    editor.save.mutate({ displayName: editor.displayName.trim(), textContent: editor.textContent.trim(), tagIds: editor.tagIds,
      ...(editor.selectedFolderId ? { folderId: editor.selectedFolderId } : {}) }, { onSuccess: props.onClose })
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending) props.onClose() }}>
    <DialogContent onCloseAutoFocus={onCloseAutoFocus} closeLabel={m.common_cancel()} className="flex max-h-[90dvh] flex-col gap-4 sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{props.asset ? m.assets_text_edit() : m.assets_text_create()}</DialogTitle>
        <DialogDescription>{m.assets_text_hint()}</DialogDescription>
      </DialogHeader>
      <form className="flex min-h-0 flex-col gap-4" onSubmit={event => { event.preventDefault(); submit() }}>
        <div className="grid min-h-0 gap-4 overflow-y-auto pb-1">
          <div className="grid gap-2"><Label htmlFor="text-asset-name">{m.common_name()}</Label>
            <Input autoFocus id="text-asset-name" value={editor.displayName} maxLength={160} disabled={pending}
              onChange={event => editor.setDisplayName(event.target.value)} placeholder={m.assets_text_name_placeholder()} /></div>
          <div className="grid gap-2"><Label htmlFor="text-asset-content">{m.assets_text_content()}</Label>
            <Textarea id="text-asset-content" className="h-48 resize-none overflow-y-auto field-sizing-fixed text-caption leading-6" value={editor.textContent} maxLength={100_000} disabled={pending}
              onChange={event => editor.setTextContent(event.target.value)} placeholder={m.assets_text_content_placeholder()} /></div>
          <div className="grid gap-2"><Label htmlFor="text-asset-folder">{m.assets_folder()}</Label>
            <Select value={editor.selectedFolderId || '__unfiled'} onValueChange={value => editor.setFolderId(value === '__unfiled' ? '' : value)} disabled={pending}>
              <SelectTrigger id="text-asset-folder" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="__unfiled">{m.assets_unfiled()}</SelectItem>
                {editor.folders.data?.items.map(folder => <SelectItem key={folder.id} value={folder.id}>{folder.name}</SelectItem>)}
              </SelectContent>
            </Select></div>
          <AssetTagsEditor tags={editor.tags.data?.items ?? []} value={editor.tagIds} onChange={editor.setSelectedTags} onPendingChange={setCreatingTag} disabled={pending} />
          {editor.tags.isError ? <Button type="button" variant="outline" size="sm" onClick={() => void editor.tags.refetch()}>{m.canvas_assets_retry()}</Button> : null}
        </div>
        {editor.save.error ? <p role="alert" className="text-xs text-destructive">{getErrorMessage(editor.save.error, m.assets_mutation_failed())}</p> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={props.onClose}>{m.common_cancel()}</Button>
          <Button type="submit" disabled={pending || !editor.displayName.trim() || !editor.textContent.trim() || (Boolean(props.presetTag) && !editor.tags.data)}>
            {editor.save.isPending ? <Loader2 aria-hidden className="animate-spin" /> : null}{m.common_save()}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
