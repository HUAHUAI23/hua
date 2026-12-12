import { SelectField } from '@mina/ui/components/select-field'
import { useRef, useState, type ReactElement } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Library, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { NodeOutputResource, ResourceKind } from '@mina/contracts/modules/tasks'
import { Button } from '@mina/ui/components/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuTrigger } from '@mina/ui/components/context-menu'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../app/i18n-provider'
import { ApiClientError } from '../../../lib/http'
import { assetKeys } from '../../assets/api/asset-keys'
import { listAssetFolders, saveMediaToAssetLibrary } from '../../assets/api/assets.client'
import { useCanvasStore } from '../store/canvas-store'
import { AssetMediaPreview } from './AssetMediaPreview'
import { assetPickerSelectClassName } from './CanvasAssetPicker'
import { useCanvasAssetScope } from './use-canvas-asset-scope'
import { SaveAssetTagsField } from './SaveAssetTagsField'

interface SaveTarget {
  mediaObjectId: string
  kind: ResourceKind
  title: string
}

/** The dialog owns a snapshot so a finishing run cannot silently change the result being saved. */
export function NodeAssetContextMenu({ children, nodeId, resource, title }: {
  children: ReactElement | ((actions: { save(): void; canSave: boolean; saved: boolean }) => ReactElement)
  nodeId: string
  resource?: Pick<NodeOutputResource, 'kind' | 'mediaObjectId' | 'url'> | undefined
  title: string
}) {
  const m = useMessages()
  const [target, setTarget] = useState<SaveTarget>()
  const [savedIds, setSavedIds] = useState<Set<string>>(() => new Set())
  const triggerRef = useRef<HTMLElement>(null)
  const workflowId = useCanvasStore((state) => state.hydratedWorkflowId)
  const mediaObjectId = resource?.mediaObjectId ?? /^mina:\/\/media\/([^/?#]+)$/.exec(resource?.url ?? '')?.[1]
  const saved = Boolean(mediaObjectId && savedIds.has(mediaObjectId))
  const save = () => {
    if (mediaObjectId && resource && !saved) setTarget({ mediaObjectId, kind: resource.kind, title })
  }
  return <>
    <ContextMenu>
      <ContextMenuTrigger asChild ref={triggerRef} tabIndex={0} aria-label={title} onContextMenu={(event) => event.stopPropagation()}>
        {typeof children === 'function' ? children({ save, canSave: Boolean(mediaObjectId) && !saved, saved }) : children}
      </ContextMenuTrigger>
      <ContextMenuContent className="nodrag nopan nowheel w-64" data-mina-canvas-ignore="true"
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => { if (target) event.preventDefault() }}>
        <ContextMenuLabel className="truncate px-2 py-1.5">{title}</ContextMenuLabel>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={!mediaObjectId || saved} onSelect={save}>
          {saved ? <Check aria-hidden="true" /> : <Library aria-hidden="true" />}
          {saved ? m.canvas_assets_saved() : m.canvas_assets_save_menu()}
        </ContextMenuItem>
        <p className="px-2 pb-1.5 pt-1 text-xs leading-5 text-muted-foreground">
          {mediaObjectId ? m.canvas_assets_save_menu_hint() : m.canvas_assets_no_output()}
        </p>
      </ContextMenuContent>
    </ContextMenu>
    {target ? <SaveNodeAssetDialog key={target.mediaObjectId} target={target} nodeId={nodeId} workflowId={workflowId}
      onClose={() => setTarget(undefined)}
      returnFocus={() => { triggerRef.current?.closest<HTMLElement>('.react-flow__node')?.focus() }}
      onSaved={() => {
        setSavedIds((current) => new Set([...current, target.mediaObjectId]))
        setTarget(undefined)
        toast.success(m.canvas_assets_saved())
      }} /> : null}
  </>
}

function SaveNodeAssetDialog({ target, nodeId, workflowId, onClose, onSaved, returnFocus }: {
  target: SaveTarget
  nodeId: string
  workflowId: string | undefined
  onClose(): void
  onSaved(): void
  returnFocus(): void
}) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const [name, setName] = useState(target.title.slice(0, 160))
  const [folderId, setFolderId] = useState('')
  const [tagIds, setTagIds] = useState<string[]>([])
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const savingRef = useRef(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const folders = useQuery({ queryKey: assetKeys.folders(), queryFn: listAssetFolders })
  const scopeQuery = useCanvasAssetScope(workflowId ?? '')
  const save = async () => {
    if (savingRef.current || !name.trim()) return
    savingRef.current = true
    setSaving(true)
    setError(undefined)
    try {
      await saveMediaToAssetLibrary({
        mediaObjectId: target.mediaObjectId,
        displayName: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(folderId ? { folderId } : {}),
        ...(scopeQuery.data?.type === 'project' ? { sourceProjectId: scopeQuery.data.id } : {}),
        sourceRef: { ...(workflowId ? { workflowId } : {}), nodeId },
        sourceType: 'workflow_output',
        tagIds,
      })
      void queryClient.invalidateQueries({ queryKey: assetKeys.all })
      onSaved()
    } catch (cause) {
      setError(cause instanceof ApiClientError && (cause.status === 401 || cause.status === 403)
        ? m.canvas_assets_access_failed() : m.canvas_assets_save_failed())
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !savingRef.current) onClose() }}>
    <DialogContent className="nodrag nopan nowheel max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-mina-canvas-ignore="true"
      onOpenAutoFocus={(event) => { event.preventDefault(); nameRef.current?.focus(); nameRef.current?.select() }}
      onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus() }}
      onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}>
      <div className="space-y-2 pr-6">
        <DialogTitle className="font-semibold">{m.canvas_assets_save_menu()}</DialogTitle>
        <DialogDescription className="text-xs leading-5">{m.canvas_assets_save_description()}</DialogDescription>
      </div>
      <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void save() }}>
        <div className="grid h-44 grid-rows-[minmax(0,1fr)] place-items-center overflow-hidden rounded-md bg-muted p-2">
          <AssetMediaPreview mediaObjectId={target.mediaObjectId} kind={target.kind} name={target.title} controls />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`asset-name-${nodeId}`}>{m.canvas_assets_name()}</Label>
          <Input ref={nameRef} id={`asset-name-${nodeId}`} value={name} required maxLength={160} disabled={saving}
            placeholder={m.canvas_assets_name_hint()} onChange={(event) => setName(event.target.value)} />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`asset-folder-${nodeId}`}>{m.assets_folder()}</Label>
          <SelectField
            id={`asset-folder-${nodeId}`}
            className={`${assetPickerSelectClassName} w-full max-w-none text-sm`}
            disabled={saving || folders.isPending}
            value={String(folderId)}
            onValueChange={(nextValue) => setFolderId(nextValue)}
            options={[{ value: "", label: m.assets_no_folder_option() }, ...(folders.data?.items ?? []).map((folder) => ({ value: String(folder.id), label: folder.name }))]}
          />
          {folders.isError ? <button type="button" className="text-xs text-primary hover:underline focus-visible:ring-2 focus-visible:ring-(--ring-soft)" onClick={() => void folders.refetch()}>{m.canvas_assets_folders_retry()}</button> : null}
        </div>
        <SaveAssetTagsField disabled={saving} value={tagIds} onChange={setTagIds} />
        <div className="space-y-2">
          <Label htmlFor={`asset-description-${nodeId}`}>{m.canvas_assets_description_label()}</Label>
          <Textarea id={`asset-description-${nodeId}`} className="h-20 resize-none field-sizing-fixed" value={description} maxLength={1000} disabled={saving}
            placeholder={m.canvas_assets_description_hint()} onChange={(event) => setDescription(event.target.value)} />
        </div>
        {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>{m.canvas_assets_cancel()}</Button>
          <Button type="submit" disabled={saving || !name.trim()}>
            {saving ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Library aria-hidden="true" className="size-4" />}
            {saving ? m.canvas_assets_saving() : m.canvas_assets_save()}
          </Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
