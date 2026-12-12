import { useState } from 'react'
import type { AssetLibraryItemWithRelations } from '@mina/contracts/modules/assets'
import { TextAssetDialog } from './TextAssetDialog'
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { FileText, Folder, Loader2, TriangleAlert, Upload } from 'lucide-react'
import { Button } from '@mina/ui/components/button'

import { getErrorMessage } from '../../../lib/http'
import { useI18n } from '../../../app/i18n-provider'
import { assetDropId, folderDropId } from '../domain/asset-board'
import { useAssetLibraryController } from '../hooks/use-asset-library-controller'
import { AssetCard, DraggableAssetCard, FolderCard, UploadAssetCard } from './asset-library-cards'
import { NamingDialog, MoveDialog, UploadDialog } from './asset-library-dialogs'
import { AssetLibraryFilters } from './asset-library-filters'
import {
  actionButtonClassName,
  contentClassName,
  gridClassName,
  pageClassName,
} from './asset-library-styles'

export function AssetLibraryPage() {
  const { locale, messages: m } = useI18n()
  const controller = useAssetLibraryController()
  const [textAsset, setTextAsset] = useState<AssetLibraryItemWithRelations | 'new'>()
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor),
  )
  const activeFolder = controller.selectedFolder ?? controller.allFolders.find((folder) => folder.id === controller.selectedFolderId)

  return (
    <main className={pageClassName}>
      <DndContext
        autoScroll={false}
        collisionDetection={closestCenter}
        onDragCancel={controller.handleDragCancel}
        onDragEnd={controller.handleDragEnd}
        onDragOver={controller.handleDragOver}
        onDragStart={controller.handleDragStart}
        sensors={sensors}
      >
        <section className={contentClassName}>
          <AssetLibraryFilters
            // Keep uploading primary; folder and text creation stay quiet.
            actionSlot={(
              <>
                <Button
                  disabled={controller.mutationPending}
                  onClick={controller.openCreateFolderDialog}
                  variant="ghost"
                >
                  <Folder aria-hidden="true" />
                  {m.assets_new_folder()}
                </Button>
                <Button variant="ghost" onClick={() => setTextAsset('new')}><FileText aria-hidden />{m.assets_text_create()}</Button>
                <Button disabled={controller.mutationPending} onClick={controller.openUploadDialog}>
                  <Upload aria-hidden="true" />
                  {m.assets_upload()}
                </Button>
              </>
            )}
            favoriteOnly={controller.favoriteOnly}
            foldersOnly={controller.foldersOnly}
            m={m}
            onClearFilters={controller.clearFilters}
            onSetFavoriteOnly={controller.setFavoriteOnly}
            onSetFoldersOnly={controller.setFoldersOnly}
            onSetQueryText={controller.setQueryText}
            onSetSelectedKind={controller.setSelectedKind}
            onSetSelectedSourceProjectId={controller.setSelectedSourceProjectId}
            onSetSelectedSourceType={controller.setSelectedSourceType}
            onToggleTag={controller.toggleSelectedTag}
            queryText={controller.queryText}
            selectedKind={controller.selectedKind}
            selectedSourceProjectId={controller.selectedSourceProjectId}
            selectedSourceType={controller.selectedSourceType}
            selectedTagIds={controller.selectedTagIds}
            sourceProjects={controller.sourceProjects}
            tags={controller.tags}
            {...(activeFolder ? {
              activeFolderName: activeFolder.name,
              onClearFolder: controller.clearFolder,
            } : {})}
          />

          {controller.mutationError ? (
            <p className="mt-4 flex items-start gap-2 px-6 text-sm text-destructive max-md:px-4" role="alert">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none" />
              <span className="min-w-0">{getErrorMessage(controller.mutationError, m.assets_mutation_failed())}</span>
            </p>
          ) : null}

          <div className={gridClassName}>
            {controller.folders.map((folder) => (
              <FolderCard
                folder={folder}
                isOver={controller.overId === folderDropId(folder.id)}
                key={folder.id}
                m={m}
                mutationPending={controller.mutationPending}
                onDelete={controller.deleteFolder}
                onOpen={controller.openFolder}
                onRename={controller.openRenameFolderDialog}
              />
            ))}
            {controller.foldersOnly ? null : controller.items.map((asset) => (
              <DraggableAssetCard
                asset={asset}
                disabled={controller.mutationPending}
                isOver={controller.overId === assetDropId(asset.id)}
                key={asset.id}
                locale={locale}
                m={m}
                mutationPending={controller.mutationPending}
                onEditText={setTextAsset}
                onDelete={controller.deleteAsset}
                onMove={controller.openMoveDialog}
                onToggleFavorite={controller.toggleAssetFavorite}
              />
            ))}
            {!activeFolder && !controller.assetsQuery.isLoading && !controller.foldersOnly ? (
              <UploadAssetCard disabled={controller.mutationPending} m={m} onClick={controller.openUploadDialog} />
            ) : null}
          </div>
          {controller.hasMoreAssets && !controller.foldersOnly ? (
            <div className="mt-5 flex justify-center">
              <button
                className={actionButtonClassName}
                disabled={controller.isLoadingMoreAssets}
                onClick={controller.loadMoreAssets}
                type="button"
              >
                {controller.isLoadingMoreAssets ? <Loader2 aria-hidden="true" size={16} className="animate-spin" /> : null}
                {controller.isLoadingMoreAssets ? m.assets_loading_more() : m.assets_load_more()}
              </button>
            </div>
          ) : null}
        </section>

        <DragOverlay dropAnimation={null}>
          {controller.activeAsset ? (
            <AssetCard
              asset={controller.activeAsset}
              locale={locale}
              m={m}
              mutationPending={controller.mutationPending}
              onDelete={controller.deleteAsset}
              onMove={controller.openMoveDialog}
              onToggleFavorite={controller.toggleAssetFavorite}
              overlay
            />
          ) : null}
        </DragOverlay>
      </DndContext>

      {textAsset ? <TextAssetDialog {...(textAsset !== 'new' ? { asset: textAsset } : {})} folderId={controller.selectedFolderId} onClose={() => setTextAsset(undefined)} /> : null}
      <NamingDialog
        error={controller.mutationError}
        m={m}
        onChangeName={controller.setNamingName}
        onClose={controller.closeNamingDialog}
        onSubmit={controller.submitNaming}
        pending={controller.mutationPending}
        state={controller.namingState}
      />
      <UploadDialog
        folders={controller.allFolders}
        locale={locale}
        m={m}
        onChangeDescription={controller.setUploadDescription}
        onChangeDisplayName={controller.setUploadDisplayName}
        onChangeFile={controller.setUploadFile}
        onChangeFolder={controller.setUploadFolderId}
        onClose={controller.closeUploadDialog}
        onSubmit={controller.submitUpload}
        onChangeTags={controller.setUploadTags}
        pending={controller.mutationPending}
        state={controller.uploadState}
        tags={controller.tags}
      />
      <MoveDialog
        folders={controller.allFolders}
        m={m}
        onChangeFolder={controller.setMoveFolderId}
        onChangeFolderQuery={controller.setMoveFolderQuery}
        onClose={controller.closeMoveDialog}
        onCreateFolder={controller.createFolderForMove}
        onSubmit={controller.submitMove}
        pending={controller.mutationPending}
        state={controller.moveState}
      />
    </main>
  )
}
