import type { ReactNode } from 'react'
import { useRef, useState } from 'react'
import type { AssetLibraryKind, AssetLibrarySourceType, AssetTag } from '@mina/contracts/modules/assets'
import { ArrowLeft, FileAudio, FileImage, FileText, FileVideo, Folder, Heart, Search, SlidersHorizontal, X } from 'lucide-react'

import { Popover, PopoverAnchor, PopoverContent } from '@mina/ui/components/popover'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { assetTagLabel } from '../domain/asset-labels'
import type { WebMessages } from '../../../lib/i18n-messages'
import {
  activeChipClassName,
  backButtonClassName,
  chipClassName,
  filterChipsRowClassName,
  filterClearButtonClassName,
  filterPanelClassName,
  filterScrollRowClassName,
  filterSectionClassName,
  filterSectionLabelClassName,
  searchClassName,
  searchClearButtonClassName,
  searchInputClassName,
  searchTokenClassName,
  searchTokenRemoveClassName,
  segmentItemClassName,
  segmentedGroupClassName,
  toolbarActionsClassName,
  toolbarClassName,
  toolbarRowClassName,
} from './asset-library-styles'

const assetKinds = ['image', 'video', 'audio', 'text'] as const
const assetSourceTypes = ['local_upload', 'workflow_output', 'external_import'] as const
type VisibleAssetSourceType = (typeof assetSourceTypes)[number]

const visibleAssetSourceTypeFromValue = (value: string): VisibleAssetSourceType | undefined =>
  assetSourceTypes.find((sourceType) => sourceType === value)

const isVisibleAssetSourceType = (value: AssetLibrarySourceType | undefined): value is VisibleAssetSourceType =>
  value !== undefined && assetSourceTypes.includes(value as VisibleAssetSourceType)

const sourceTypeLabel = (sourceType: AssetLibrarySourceType, m: WebMessages): string => {
  if (sourceType === 'local_upload') return m.assets_source_type_local_upload()
  if (sourceType === 'workflow_output') return m.assets_source_type_workflow_output()
  return m.assets_source_type_external_import()
}

const kindLabel = (kind: AssetLibraryKind, m: WebMessages): string =>
  kind === 'text' ? m.assets_kind_text() : kind === 'image' ? m.assets_kind_image() : kind === 'video' ? m.assets_kind_video() : m.assets_kind_audio()

interface TagChipsProps {
  activeIds: string[]
  m: WebMessages
  tags: AssetTag[]
  onToggle(tag: AssetTag): void
}

export function TagChips({ activeIds, m, onToggle, tags }: TagChipsProps) {
  return (
    <div className={filterChipsRowClassName} aria-label={m.assets_tag_filters()}>
      {tags.map((tag) => {
        const active = activeIds.includes(tag.id)
        return (
          <button className={cn(chipClassName, active && activeChipClassName)} key={tag.id} onClick={() => onToggle(tag)} type="button">
            {assetTagLabel(tag, m)}
            {tag.usageCount > 0 ? <span className="ml-1 opacity-70">{tag.usageCount}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

interface SourceProject {
  id: string
  name: string
}

interface ActiveFilter {
  key: string
  label: string
  onRemove(): void
}

interface AssetLibraryFiltersProps {
  actionSlot?: ReactNode
  activeFolderName?: string
  favoriteOnly: boolean
  foldersOnly: boolean
  m: WebMessages
  queryText: string
  selectedKind: AssetLibraryKind | undefined
  selectedSourceProjectId: string | undefined
  selectedSourceType: AssetLibrarySourceType | undefined
  selectedTagIds: string[]
  sourceProjects: SourceProject[]
  tags: AssetTag[]
  onClearFilters(): void
  onClearFolder?(): void
  onSetFavoriteOnly(value: boolean): void
  onSetFoldersOnly(value: boolean): void
  onSetQueryText(value: string): void
  onSetSelectedKind(value: AssetLibraryKind | undefined): void
  onSetSelectedSourceProjectId(value: string | undefined): void
  onSetSelectedSourceType(value: AssetLibrarySourceType | undefined): void
  onToggleTag(tag: AssetTag): void
}

function FilterSection({ children, title }: { children: ReactNode; title: string }) {
  return (
    <div className={filterSectionClassName}>
      <span className={filterSectionLabelClassName}>{title}</span>
      {children}
    </div>
  )
}

export function AssetLibraryFilters({
  actionSlot,
  activeFolderName,
  favoriteOnly,
  foldersOnly,
  m,
  onClearFilters,
  onClearFolder,
  onSetFavoriteOnly,
  onSetFoldersOnly,
  onSetQueryText,
  onSetSelectedKind,
  onSetSelectedSourceProjectId,
  onSetSelectedSourceType,
  onToggleTag,
  queryText,
  selectedKind,
  selectedSourceProjectId,
  selectedSourceType,
  selectedTagIds,
  sourceProjects,
  tags,
}: AssetLibraryFiltersProps) {
  const [filtersOpen, setFiltersOpen] = useState(false)
  const fieldRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const selectedSourceTypeValue = isVisibleAssetSourceType(selectedSourceType) ? selectedSourceType : ''

  const activeFilters: ActiveFilter[] = []
  if (foldersOnly) activeFilters.push({ key: 'folders', label: m.assets_folders_only(), onRemove: () => onSetFoldersOnly(false) })
  if (favoriteOnly) activeFilters.push({ key: 'favorites', label: m.assets_favorites(), onRemove: () => onSetFavoriteOnly(false) })
  for (const tag of tags) {
    if (selectedTagIds.includes(tag.id)) activeFilters.push({ key: `tag-${tag.id}`, label: assetTagLabel(tag, m), onRemove: () => onToggleTag(tag) })
  }
  if (selectedKind) activeFilters.push({ key: 'kind', label: kindLabel(selectedKind, m), onRemove: () => onSetSelectedKind(undefined) })
  if (isVisibleAssetSourceType(selectedSourceType)) {
    activeFilters.push({ key: 'sourceType', label: sourceTypeLabel(selectedSourceType, m), onRemove: () => onSetSelectedSourceType(undefined) })
  }
  if (selectedSourceProjectId) {
    const project = sourceProjects.find((candidate) => candidate.id === selectedSourceProjectId)
    if (project) activeFilters.push({ key: 'sourceProject', label: project.name, onRemove: () => onSetSelectedSourceProjectId(undefined) })
  }
  const activeFilterCount = activeFilters.length

  return (
    <div className={toolbarClassName}>
      <div className={toolbarRowClassName}>
        {activeFolderName ? (
          <button className={backButtonClassName} onClick={onClearFolder} type="button">
            <ArrowLeft aria-hidden="true" size={15} />
            <span className="truncate">{activeFolderName}</span>
          </button>
        ) : null}

        <Popover open={filtersOpen} onOpenChange={setFiltersOpen}>
          <PopoverAnchor asChild>
            <div className={searchClassName} onClick={() => inputRef.current?.focus()} ref={fieldRef}>
              <Search aria-hidden="true" className="flex-none transition-colors group-focus-within/search:text-foreground" size={16} />
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                {activeFilters.map((filter) => (
                  <span className={searchTokenClassName} key={filter.key}>
                    {filter.label}
                    <button
                      aria-label={`${m.assets_remove_filter()} ${filter.label}`}
                      className={searchTokenRemoveClassName}
                      onClick={(event) => {
                        event.stopPropagation()
                        filter.onRemove()
                      }}
                      type="button"
                    >
                      <X aria-hidden="true" size={11} />
                    </button>
                  </span>
                ))}
                <input
                  aria-label={m.assets_search_label()}
                  className={searchInputClassName}
                  id="asset-library-search"
                  onChange={(event) => onSetQueryText(event.target.value)}
                  onFocus={() => setFiltersOpen(true)}
                  onKeyDown={(event) => {
                    // Backspace on an empty query removes the last filter token, like an email "To" field.
                    const lastFilter = activeFilters.at(-1)
                    if (event.key === 'Backspace' && queryText.length === 0 && lastFilter) {
                      event.preventDefault()
                      lastFilter.onRemove()
                    }
                  }}
                  placeholder={activeFilterCount > 0 ? '' : m.assets_search_placeholder()}
                  type="search"
                  ref={inputRef}
                  value={queryText}
                />
              </div>
              {queryText.length > 0 ? (
                <button
                  aria-label={m.assets_clear_search()}
                  className={searchClearButtonClassName}
                  onClick={(event) => {
                    event.stopPropagation()
                    onSetQueryText('')
                  }}
                  type="button"
                >
                  <X aria-hidden="true" size={13} />
                </button>
              ) : null}
              <button
                aria-label={m.assets_filters_button()}
                className={cn(
                  searchClearButtonClassName,
                  (filtersOpen || activeFilterCount > 0) && 'bg-accent text-foreground',
                )}
                onClick={(event) => {
                  event.stopPropagation()
                  setFiltersOpen((open) => !open)
                }}
                type="button"
              >
                <SlidersHorizontal aria-hidden="true" size={15} />
              </button>
            </div>
          </PopoverAnchor>
          <PopoverContent
            align="start"
            aria-label={m.assets_filters_button()}
            className={filterPanelClassName}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onOpenAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              // Keep the panel open while interacting with the search field it is anchored to.
              const target = event.target as Element | null
              if (target && fieldRef.current?.contains(target)) {
                event.preventDefault()
              }
            }}
            sideOffset={8}
          >
            <FilterSection title={m.assets_filter_scope()}>
              <div className={filterChipsRowClassName}>
                <button className={cn(chipClassName, foldersOnly && activeChipClassName)} onClick={() => onSetFoldersOnly(!foldersOnly)} type="button">
                  <Folder aria-hidden="true" size={13} />
                  {m.assets_folders_only()}
                </button>
                <button className={cn(chipClassName, favoriteOnly && activeChipClassName)} onClick={() => onSetFavoriteOnly(!favoriteOnly)} type="button">
                  <Heart aria-hidden="true" size={13} />
                  {m.assets_favorites()}
                </button>
              </div>
            </FilterSection>

            {tags.length > 0 ? (
              <FilterSection title={m.assets_filter_tags()}>
                <TagChips activeIds={selectedTagIds} m={m} onToggle={onToggleTag} tags={tags} />
              </FilterSection>
            ) : null}

            <FilterSection title={m.assets_filter_kind()}>
              <ToggleGroup
                aria-label={m.assets_filter_kind()}
                className={segmentedGroupClassName}
                onValueChange={(value) => onSetSelectedKind(value ? (value as AssetLibraryKind) : undefined)}
                spacing={0.5}
                type="single"
                value={selectedKind ?? ''}
              >
                {assetKinds.map((kind) => (
                  <ToggleGroupItem className={segmentItemClassName} key={kind} value={kind}>
                    {kind === 'image' ? <FileImage aria-hidden="true" className="size-3.5" /> : null}
                    {kind === 'video' ? <FileVideo aria-hidden="true" className="size-3.5" /> : null}
                    {kind === 'audio' ? <FileAudio aria-hidden="true" className="size-3.5" /> : null}
                    {kind === 'text' ? <FileText aria-hidden="true" className="size-3.5" /> : null}
                    {kindLabel(kind, m)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </FilterSection>

            <FilterSection title={m.assets_filter_source()}>
              <ToggleGroup
                aria-label={m.assets_source_type_filter()}
                className={segmentedGroupClassName}
                onValueChange={(value) => onSetSelectedSourceType(value ? visibleAssetSourceTypeFromValue(value) : undefined)}
                spacing={0.5}
                type="single"
                value={selectedSourceTypeValue}
              >
                {assetSourceTypes.map((sourceType) => (
                  <ToggleGroupItem className={segmentItemClassName} key={sourceType} value={sourceType}>
                    {sourceTypeLabel(sourceType, m)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </FilterSection>

            {sourceProjects.length > 0 ? (
              <FilterSection title={m.assets_filter_source_project()}>
                <div className={filterScrollRowClassName} aria-label={m.assets_source_project_filter()}>
                  {sourceProjects.map((project) => {
                    const active = selectedSourceProjectId === project.id
                    return (
                      <button
                        className={cn(chipClassName, 'max-w-full', active && activeChipClassName)}
                        key={project.id}
                        onClick={() => onSetSelectedSourceProjectId(active ? undefined : project.id)}
                        type="button"
                      >
                        <span className="truncate">{project.name}</span>
                      </button>
                    )
                  })}
                </div>
              </FilterSection>
            ) : null}

            {activeFilterCount > 0 ? (
              <button className={filterClearButtonClassName} onClick={onClearFilters} type="button">
                <X aria-hidden="true" size={13} />
                {m.assets_clear_filters()}
              </button>
            ) : null}
          </PopoverContent>
        </Popover>

        {actionSlot ? <div className={toolbarActionsClassName}>{actionSlot}</div> : null}
      </div>
    </div>
  )
}
