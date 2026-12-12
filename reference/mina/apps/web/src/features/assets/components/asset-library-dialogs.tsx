import { SelectField } from '@mina/ui/components/select-field'
import { useState, type FormEvent } from 'react'
import type { AssetFolderWithCount, AssetTag } from '@mina/contracts/modules/assets'
import { Search } from 'lucide-react'
import type { MinaLocale } from '@mina/i18n'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import type { WebMessages } from '../../../lib/i18n-messages'
import { getErrorMessage } from '../../../lib/http'
import type { AssetMoveState, AssetNamingState, AssetUploadState } from '../hooks/use-asset-library-controller'
import { AssetFilePicker } from './asset-file-picker'
import { activeChipClassName, dialogInputClassName, searchClassName } from './asset-library-styles'
import { AssetTagsEditor } from './AssetTagsEditor'

interface NamingDialogProps {
  error?: unknown
  m: WebMessages
  pending: boolean
  state: AssetNamingState | null
  onChangeName(name: string): void
  onClose(): void
  onSubmit(): void
}

export function NamingDialog({ error, m, onChangeName, onClose, onSubmit, pending, state }: NamingDialogProps) {
  const copy = state
    ? state.kind === 'rename-folder'
      ? {
          description: m.assets_rename_folder_description(),
          submit: m.assets_save(),
          title: m.assets_rename_folder(),
        }
      : {
          description: m.assets_name_folder_description(),
          submit: m.assets_create(),
          title: m.assets_name_folder_title(),
        }
    : undefined

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onSubmit()
  }
  return (
    <Dialog open={Boolean(state)} onOpenChange={(open) => {
      if (!open && !pending) onClose()
    }}>
      <DialogContent className="bg-surface-container-lowest">
        {state && copy ? (
          <form className="grid gap-4" onSubmit={handleSubmit}>
            <DialogHeader>
              <DialogTitle>{copy.title}</DialogTitle>
              <DialogDescription>{copy.description}</DialogDescription>
            </DialogHeader>
            <Input
              autoFocus
              className={dialogInputClassName}
              maxLength={120}
              onChange={(event) => onChangeName(event.target.value)}
              required
              value={state.name}
            />
            {error ? (
              <p className="m-0 text-xs font-medium text-destructive" role="status">
                {getErrorMessage(error, m.assets_mutation_failed())}
              </p>
            ) : null}
            <DialogFooter>
              <Button disabled={pending} onClick={onClose} type="button" variant="outline">
                {m.assets_cancel()}
              </Button>
              <Button disabled={pending || state.name.trim().length === 0} type="submit">
                {copy.submit}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

interface UploadDialogProps {
  folders: AssetFolderWithCount[]
  locale: MinaLocale
  m: WebMessages
  pending: boolean
  state: AssetUploadState | null
  tags: AssetTag[]
  onChangeDescription(value: string): void
  onChangeDisplayName(value: string): void
  onChangeFile(file: File | null): void
  onChangeFolder(folderId: string | undefined): void
  onClose(): void
  onSubmit(): void
  onChangeTags(ids: string[]): void
}

export function UploadDialog({
  folders,
  locale,
  m,
  onChangeDescription,
  onChangeDisplayName,
  onChangeFile,
  onChangeFolder,
  onClose,
  onSubmit,
  onChangeTags,
  pending: saving,
  state,
  tags,
}: UploadDialogProps) {
  const [creatingTag, setCreatingTag] = useState(false)
  const pending = saving || creatingTag
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onSubmit()
  }
  return (
    <Dialog open={Boolean(state)} onOpenChange={(open) => {
      if (!open && !pending) onClose()
    }}>
      <DialogContent closeLabel={m.assets_cancel()} showCloseButton={!pending} className="flex max-h-[90dvh] flex-col sm:max-w-2xl">
        <form className="flex min-h-0 flex-col gap-4" onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>{m.assets_upload()}</DialogTitle>
            <DialogDescription>{m.assets_upload_dialog_description()}</DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 gap-4 overflow-y-auto pb-1">
            <AssetFilePicker file={state?.file} locale={locale} m={m} onChangeFile={onChangeFile} pending={pending} />
            <div className="grid gap-2"><Label htmlFor="upload-asset-name">{m.assets_display_name()}</Label>
              <Input id="upload-asset-name" disabled={pending} className={dialogInputClassName} onChange={event => onChangeDisplayName(event.target.value)} placeholder={m.assets_display_name()} value={state?.displayName ?? ''} />
            </div>
            <div className="grid gap-2"><Label htmlFor="upload-asset-description">{m.assets_description()}</Label>
              <Textarea id="upload-asset-description" disabled={pending} className="h-24 resize-none overflow-y-auto field-sizing-fixed" onChange={event => onChangeDescription(event.target.value)} placeholder={m.assets_description()} value={state?.description ?? ''} />
            </div>
            <div className="grid gap-2"><Label htmlFor="upload-asset-folder">{m.assets_folder()}</Label>
            <SelectField
              id="upload-asset-folder"
              disabled={pending}
              aria-label={m.assets_folder()}
              onValueChange={(nextValue) => onChangeFolder(nextValue || undefined)}
              value={String(state?.folderId ?? '')}
              options={[{ value: "", label: m.assets_no_folder_option() }, ...folders.map((folder) => ({ value: String(folder.id), label: folder.name }))]}
            />
            </div>
            <AssetTagsEditor tags={tags} value={state?.tagIds ?? []} onChange={onChangeTags} onPendingChange={setCreatingTag} disabled={pending} />
          </div>
          <DialogFooter className="shrink-0">
            <Button disabled={pending} onClick={onClose} type="button" variant="secondary">{m.assets_cancel()}</Button>
            <Button disabled={pending || !state?.file} type="submit">{m.assets_upload_submit()}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

interface MoveDialogProps {
  folders: AssetFolderWithCount[]
  m: WebMessages
  pending: boolean
  state: AssetMoveState | null
  onChangeFolderQuery(query: string): void
  onChangeFolder(folderId: string | undefined): void
  onCreateFolder(): void
  onClose(): void
  onSubmit(): void
}

export function MoveDialog({ folders, m, onChangeFolder, onChangeFolderQuery, onClose, onCreateFolder, onSubmit, pending, state }: MoveDialogProps) {
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onSubmit()
  }
  const folderQuery = state?.folderQuery.trim() ?? ''
  const normalizedQuery = folderQuery.toLowerCase()
  const filteredFolders = normalizedQuery
    ? folders.filter((folder) => folder.name.toLowerCase().includes(normalizedQuery) || folder.slug.includes(normalizedQuery))
    : folders
  const canCreateFolder = Boolean(folderQuery) && !folders.some((folder) => folder.name.toLowerCase() === normalizedQuery)

  return (
    <AlertDialog open={Boolean(state)} onOpenChange={(open) => {
      if (!open && !pending) onClose()
    }}>
      <AlertDialogContent>
        <form className="grid gap-5" onSubmit={handleSubmit}>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.assets_move_to_folder()}</AlertDialogTitle>
            <AlertDialogDescription>{state ? m.assets_move_dialog_description({ title: state.asset.displayName }) : ''}</AlertDialogDescription>
          </AlertDialogHeader>
          <label className={searchClassName} htmlFor="asset-move-folder-search">
            <span className="sr-only">{m.assets_move_folder_search_label()}</span>
            <Search aria-hidden="true" size={16} />
            <input
              className="min-w-0 flex-1 border-0 bg-transparent text-sm font-semibold text-foreground outline-0 placeholder:text-muted-foreground"
              id="asset-move-folder-search"
              onChange={(event) => onChangeFolderQuery(event.target.value)}
              placeholder={m.assets_move_folder_search_placeholder()}
              value={state?.folderQuery ?? ''}
            />
          </label>
          <div className="grid max-h-72 gap-2 overflow-y-auto pr-1">
            <button
              className={cn(
                'flex h-10 items-center justify-between rounded-md bg-surface-container-high px-3 text-left text-sm font-semibold text-foreground-secondary hover:text-foreground',
                !state?.folderId && activeChipClassName,
              )}
              onClick={() => onChangeFolder(undefined)}
              type="button"
            >
              {m.assets_no_folder_option()}
            </button>
            {filteredFolders.map((folder) => (
              <button
                className={cn(
                  'flex h-10 items-center justify-between rounded-md bg-surface-container-high px-3 text-left text-sm font-semibold text-foreground-secondary hover:text-foreground',
                  state?.folderId === folder.id && activeChipClassName,
                )}
                key={folder.id}
                onClick={() => onChangeFolder(folder.id)}
                type="button"
              >
                <span className="min-w-0 truncate">{folder.name}</span>
                <span className="text-xs opacity-70">{m.assets_folder_count({ count: folder.assetCount })}</span>
              </button>
            ))}
            {canCreateFolder ? (
              <button className="flex h-8 items-center rounded-md px-2 text-left text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground" onClick={onCreateFolder} type="button">
                {m.assets_create_folder_named({ name: folderQuery })}
              </button>
            ) : null}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{m.assets_cancel()}</AlertDialogCancel>
            <Button disabled={pending} type="submit">{m.assets_save()}</Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}
