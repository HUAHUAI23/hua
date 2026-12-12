import type { CSSProperties, ReactNode } from 'react'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import { CSS } from '@dnd-kit/utilities'
import type { AssetFolderWithCount, AssetLibraryItemWithRelations } from '@mina/contracts/modules/assets'
import { formatRelativeTime } from '@mina/i18n'
import {
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  Heart,
  MoreVertical,
  MoveRight,
  Pencil,
  Trash2,
  Upload,
} from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { cn } from '@mina/ui/lib/utils'

import type { MinaLocale } from '@mina/i18n'

import { assetTagLabel } from '../domain/asset-labels'
import type { WebMessages } from '../../../lib/i18n-messages'
import { MediaImage } from '../../../components/media/MediaImage'
import { MediaPreviewButton } from '../../../components/media/MediaPreviewButton'
import { mediaObjectContentUrl } from '../../../lib/media-url'
import {
  assetDragId,
  assetDropId,
  folderDropId,
  type AssetDragData,
  type AssetDropData,
} from '../domain/asset-board'
import {
  activeDropClassName,
  cardClassName,
  iconButtonClassName,
  overlayClassName,
  thumbnailClassName,
  uploadCardClassName,
} from './asset-library-styles'

const kindIcon = {
  audio: FileAudio,
  file: FileText,
  image: FileImage,
  video: FileVideo,
} as const

interface AssetPreviewProps {
  asset: AssetLibraryItemWithRelations
  label: string
}

function AssetPreview({ asset, label }: AssetPreviewProps) {
  if (asset.textContent !== undefined) return <div className={cn(thumbnailClassName, 'bg-muted p-4')} aria-label={label}><p className="line-clamp-6 whitespace-pre-wrap break-words text-caption leading-6 text-muted-foreground">{asset.textContent}</p></div>
  const media = asset.mediaObject
  if (!media) return null
  const Icon = kindIcon[media.kind]
  const isImage = media.kind === 'image'

  return (
    <div className={thumbnailClassName} aria-label={label}>
      {isImage ? (
        <MediaImage
          alt=""
          className="size-full object-cover"
          decoding="async"
          fallback={(
            <>
              <div className="absolute inset-0 bg-surface-container-low" />
              <div className="absolute inset-0 grid place-items-center text-muted-foreground">
                <span className="grid size-12 place-items-center rounded-md bg-surface-container-lowest ring-1 ring-border ring-inset">
                  <Icon aria-hidden="true" size={24} />
                </span>
              </div>
            </>
          )}
          loading="lazy"
          source={{ type: 'media', media: { mediaObjectId: media.id, url: media.url } }}
        />
      ) : (
        <div className="absolute inset-0 bg-surface-container-low" />
      )}
      {!isImage ? (
        <div className="absolute inset-0 grid place-items-center text-muted-foreground">
          <span className="grid size-12 place-items-center rounded-md bg-surface-container-lowest ring-1 ring-border ring-inset">
            <Icon aria-hidden="true" size={24} />
          </span>
        </div>
      ) : null}
    </div>
  )
}

interface UploadAssetCardProps {
  disabled: boolean
  m: WebMessages
  onClick(): void
}

export function UploadAssetCard({ disabled, m, onClick }: UploadAssetCardProps) {
  return (
    <button className={uploadCardClassName} disabled={disabled} onClick={onClick} type="button">
      <div className="relative aspect-[4/3] overflow-hidden rounded-md border border-dashed border-border bg-surface-container-lowest transition-colors group-hover:border-input group-hover:bg-accent">
        <div className="absolute inset-3 rounded-md border border-dashed border-border transition-colors group-hover:border-primary/25" />
        <div className="absolute inset-0 grid place-items-center">
          <span className="flex size-9 items-center justify-center rounded-md bg-muted text-muted-foreground transition-colors group-hover:bg-foreground group-hover:text-background">
            <Upload aria-hidden="true" size={20} />
          </span>
        </div>
      </div>
      <span className="mt-2 block px-1 text-sm font-medium text-foreground-secondary group-hover:text-foreground">{m.assets_upload()}</span>
    </button>
  )
}

interface FolderCardProps {
  folder: AssetFolderWithCount
  isOver?: boolean
  m: WebMessages
  mutationPending: boolean
  overlay?: boolean
  onDelete(folderId: string): void
  onOpen(folder: AssetFolderWithCount): void
  onRename(folder: AssetFolderWithCount): void
}

export function FolderCard({ folder, isOver = false, m, mutationPending, onDelete, onOpen, onRename, overlay = false }: FolderCardProps) {
  const { setNodeRef: setDroppableNodeRef } = useDroppable({
    data: {
      type: 'folder',
      folder,
    } satisfies AssetDropData,
    disabled: overlay || mutationPending,
    id: folderDropId(folder.id),
  })

  return (
    <article className={cn(cardClassName, isOver && activeDropClassName, overlay && overlayClassName)} ref={overlay ? undefined : setDroppableNodeRef}>
      <button
        aria-label={m.assets_open_folder({ name: folder.name })}
        className="block w-full rounded-md text-left focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
        onClick={() => onOpen(folder)}
        type="button"
      >
        <div className={thumbnailClassName}>
          <div className="absolute inset-0 bg-surface-container-low" />
          <div className="absolute left-5 right-5 top-11 h-16 rounded-md bg-surface-container-lowest ring-1 ring-border ring-inset" />
          <div className="absolute left-5 top-7 h-8 w-24 rounded-t-md bg-primary/12 ring-1 ring-primary/15 ring-inset" />
          <span className="absolute bottom-4 left-4 rounded-md bg-surface-container-lowest/90 px-2.5 py-1 text-xs font-medium text-foreground-secondary ring-1 ring-border ring-inset">
            {m.assets_folder_count({ count: folder.assetCount })}
          </span>
        </div>
      </button>
      <div className="mt-2 flex min-w-0 items-start justify-between gap-2 px-1">
        <button className="grid min-w-0 gap-0.5 text-left" onClick={() => onOpen(folder)} type="button">
          <h3 className="m-0 truncate text-sm leading-5 font-medium text-foreground">{folder.name}</h3>
          <p className="m-0 truncate text-xs font-medium text-muted-foreground">{m.assets_folder()}</p>
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button aria-label={m.assets_more_actions({ title: folder.name })} className={iconButtonClassName} size="icon-sm" type="button" variant="ghost">
              <MoreVertical aria-hidden="true" size={18} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem disabled={mutationPending} onClick={() => onRename(folder)}>
              <Pencil aria-hidden="true" size={15} />
              {m.assets_rename_folder()}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={mutationPending} onClick={() => onDelete(folder.id)} variant="destructive">
              <Trash2 aria-hidden="true" size={15} />
              {m.assets_delete_folder()}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </article>
  )
}

interface AssetCardProps {
  onEditText?(asset: AssetLibraryItemWithRelations): void
  actionSlot?: ReactNode
  asset: AssetLibraryItemWithRelations
  isOver?: boolean
  locale: MinaLocale
  m: WebMessages
  mutationPending: boolean
  overlay?: boolean
  onDelete(asset: AssetLibraryItemWithRelations): void
  onMove(asset: AssetLibraryItemWithRelations): void
  onToggleFavorite(asset: AssetLibraryItemWithRelations): void
}

export function AssetCard({ actionSlot, asset, isOver = false, locale, m, mutationPending, onDelete, onMove, onToggleFavorite, onEditText, overlay = false }: AssetCardProps) {
  const { setNodeRef: setDroppableNodeRef } = useDroppable({
    data: {
      type: 'asset',
      asset,
    } satisfies AssetDropData,
    disabled: overlay || mutationPending,
    id: assetDropId(asset.id),
  })

  return (
    <article className={cn(cardClassName, isOver && activeDropClassName, overlay && overlayClassName)} ref={overlay ? undefined : setDroppableNodeRef}>
      <div className="relative block w-full rounded-md text-left">
        {asset.textContent !== undefined && !overlay ? <Button type="button" variant="ghost" className="block h-auto w-full p-0 text-left font-normal" aria-label={m.assets_preview_label({ title: asset.displayName })} onClick={() => onEditText?.(asset)}>
          <AssetPreview asset={asset} label={m.assets_preview_label({ title: asset.displayName })} />
        </Button> : <AssetPreview asset={asset} label={m.assets_preview_label({ title: asset.displayName })} />}
        {!overlay && asset.mediaObject && asset.mediaObjectId && asset.mediaObject.kind !== 'file' ? <MediaPreviewButton className="absolute right-2 bottom-2 bg-background text-foreground-secondary"
          id={asset.mediaObjectId} kind={asset.mediaObject.kind} title={asset.displayName} url={mediaObjectContentUrl(asset.mediaObjectId)} disabled={asset.mediaObject.status !== 'ready'} /> : null}
      </div>
      <div className="mt-2 flex min-w-0 items-start justify-between gap-2 px-1">
        <div className="grid min-w-0 gap-0.5 text-left">
          <h3 className="m-0 truncate text-sm leading-5 font-medium text-foreground">{asset.displayName}</h3>
          <p className="m-0 truncate text-xs font-medium text-muted-foreground">
            {asset.folder?.name ?? m.assets_unfiled()} · {formatRelativeTime(asset.updatedAt, locale)}
          </p>
          {asset.tags.length > 0 ? (
            <div className="mt-1 flex min-w-0 flex-wrap gap-1.5">
              {asset.tags.slice(0, 3).map((tag) => (
                <span className="rounded-md bg-surface-container-low px-1.5 py-0.5 text-micro font-medium text-muted-foreground ring-1 ring-border ring-inset" key={tag.id}>{assetTagLabel(tag, m)}</span>
              ))}
            </div>
          ) : null}
        </div>
        {overlay ? null : actionSlot ?? (
          <AssetActions
            asset={asset}
            m={m}
            mutationPending={mutationPending}
            onEditText={onEditText}
            onDelete={onDelete}
            onMove={onMove}
            onToggleFavorite={onToggleFavorite}
          />
        )}
      </div>
    </article>
  )
}

interface AssetActionsProps {
  onEditText?: ((asset: AssetLibraryItemWithRelations) => void) | undefined
  asset: AssetLibraryItemWithRelations
  m: WebMessages
  mutationPending: boolean
  onDelete(asset: AssetLibraryItemWithRelations): void
  onMove(asset: AssetLibraryItemWithRelations): void
  onToggleFavorite(asset: AssetLibraryItemWithRelations): void
}

function AssetActions({ asset, m, mutationPending, onDelete, onMove, onToggleFavorite, onEditText }: AssetActionsProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={m.assets_more_actions({ title: asset.displayName })} className={iconButtonClassName} size="icon-sm" type="button" variant="ghost">
          <MoreVertical aria-hidden="true" size={18} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {asset.textContent !== undefined ? <DropdownMenuItem disabled={mutationPending} onClick={() => onEditText?.(asset)}><Pencil aria-hidden />{m.assets_text_edit()}</DropdownMenuItem> : null}
        <DropdownMenuItem disabled={mutationPending} onClick={() => onToggleFavorite(asset)}>
          <Heart aria-hidden="true" size={15} />
          {asset.favoritedAt ? m.assets_unfavorite() : m.assets_favorite()}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={mutationPending} onClick={() => onMove(asset)}>
          <MoveRight aria-hidden="true" size={15} />
          {m.assets_move_to_folder()}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={mutationPending} onClick={() => onDelete(asset)} variant="destructive">
          <Trash2 aria-hidden="true" size={15} />
          {m.assets_delete_asset()}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface DraggableAssetCardProps extends Omit<AssetCardProps, 'actionSlot' | 'overlay'> {
  disabled?: boolean
}

export function DraggableAssetCard({ disabled = false, ...props }: DraggableAssetCardProps) {
  const { attributes, isDragging, listeners, setNodeRef, transform } = useDraggable({
    data: {
      type: 'asset',
      asset: props.asset,
    } satisfies AssetDragData,
    disabled,
    id: assetDragId(props.asset.id),
  })
  const style = {
    transform: CSS.Translate.toString(transform),
  } satisfies CSSProperties

  return (
    <div
      className={cn('min-w-0 cursor-grab active:cursor-grabbing', isDragging && 'relative z-20')}
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
    >
      <AssetCard
        {...props}
        actionSlot={(
          <div
            onKeyDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <AssetActions
              asset={props.asset}
              m={props.m}
              mutationPending={props.mutationPending}
              onEditText={props.onEditText}
              onDelete={props.onDelete}
              onMove={props.onMove}
              onToggleFavorite={props.onToggleFavorite}
            />
          </div>
        )}
      />
    </div>
  )
}
