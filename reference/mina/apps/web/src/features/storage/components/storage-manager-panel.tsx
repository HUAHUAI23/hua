import { useMemo, useState } from 'react'
import type { StorageObject, StorageObjectListQuery } from '@mina/contracts/modules/storage'
import { formatNumber } from '@mina/i18n'
import { Loader2, RotateCcw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { usePublicAiPlatformSettings } from '../../account/hooks/use-ai-credentials'
import { formatBytes } from '../domain/storage-domain'
import {
  useDeleteStorageObjects,
  useEmptyStorageTrash,
  useExpireStorageObjects,
  useRestoreStorageObjects,
  useStorageObjects,
  useStorageUsage,
} from '../hooks/use-storage-queries'
import { StorageObjectList } from './StorageObjectList'
import { StorageObjectUsageDialog } from './StorageObjectUsageDialog'
import { StorageUsageSummary } from './StorageUsageSummary'

const PAGE_SIZE = 24

type StorageTab = 'files' | 'trash'
type FileSort = 'created_desc' | 'size_desc'
type PendingAction = 'delete' | 'expire' | 'empty'

/**
 * The owner's own storage. Deleting moves files into a recycle bin that reports
 * how long each one can still be recovered; nothing here reaches into object
 * storage, because when the bytes actually leave is the platform's decision,
 * not a per-file one.
 */
export function StorageManagerPanel() {
  const { locale, messages: m } = useI18n()
  const [tab, setTab] = useState<StorageTab>('files')
  const [fileSort, setFileSort] = useState<FileSort>('created_desc')
  const growthOpen = usePublicAiPlatformSettings().data?.growthEnabled === true
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set())
  const [inspected, setInspected] = useState<StorageObject | undefined>(undefined)
  const [pending, setPending] = useState<PendingAction | undefined>(undefined)

  const usageQuery = useStorageUsage()
  const query = useMemo<Partial<StorageObjectListQuery>>(() => ({
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
    ...(search.trim() ? { search: search.trim() } : {}),
    sort: tab === 'trash' ? 'deleted_desc' : fileSort,
    state: tab === 'trash' ? 'in_bin' : 'live',
  }), [fileSort, page, search, tab])
  const objectsQuery = useStorageObjects(query)

  const deleteMutation = useDeleteStorageObjects()
  const restoreMutation = useRestoreStorageObjects()
  const expireMutation = useExpireStorageObjects()
  const emptyMutation = useEmptyStorageTrash()
  const isBusy = deleteMutation.isPending
    || restoreMutation.isPending
    || expireMutation.isPending
    || emptyMutation.isPending

  const items = objectsQuery.data?.items ?? []
  const selected = useMemo(() => items.filter((item) => selectedIds.has(item.id)), [items, selectedIds])
  const totalCount = objectsQuery.data?.totalCount ?? 0
  const pageCount = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  const switchTab = (next: StorageTab) => {
    setTab(next)
    setPage(0)
    setSelectedIds(new Set())
  }

  const toggleSelection = (id: string, isSelected: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (isSelected) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const runAction = async (
    action: () => Promise<{ affectedCount: number; byteSize: number; skippedIds: string[] }>,
    success: (result: { affectedCount: number; byteSize: number }) => string,
  ) => {
    try {
      const result = await action()
      setSelectedIds(new Set())
      setPending(undefined)
      toast.success(success(result))
      if (result.skippedIds.length > 0) {
        toast.warning(m.account_storage_skipped({ count: formatNumber(result.skippedIds.length, locale) }))
      }
    } catch (error) {
      toast.error(getErrorMessage(error) || m.account_storage_action_error())
    }
  }

  const confirmPending = async () => {
    const ids = selected.map((item) => item.id)
    if (pending === 'delete') {
      await runAction(
        () => deleteMutation.mutateAsync(ids),
        (result) => m.account_storage_delete_success({
          count: formatNumber(result.affectedCount, locale),
          size: formatBytes(result.byteSize, locale),
        }),
      )
      return
    }
    if (pending === 'expire') {
      await runAction(
        () => expireMutation.mutateAsync(ids),
        (result) => m.account_storage_expire_success({ count: formatNumber(result.affectedCount, locale) }),
      )
      return
    }
    await runAction(
      () => emptyMutation.mutateAsync(),
      (result) => m.account_storage_expire_success({ count: formatNumber(result.affectedCount, locale) }),
    )
  }

  const restoreSelected = () =>
    runAction(
      () => restoreMutation.mutateAsync(selected.map((item) => item.id)),
      (result) => m.account_storage_restore_success({ count: formatNumber(result.affectedCount, locale) }),
    )

  return (
    <section className="grid w-full min-w-0 gap-5">
      <h1 className="m-0 text-left text-base font-semibold leading-tight text-foreground">
        {m.account_storage_title()}
      </h1>

      {usageQuery.data
        ? (
            <StorageUsageSummary
              canUpgrade={growthOpen}
              locale={locale}
              m={m}
              onShowLargest={() => {
                switchTab('files')
                setFileSort('size_desc')
              }}
              usage={usageQuery.data}
            />
          )
        : <Skeleton className="h-52 w-full rounded-md" />}

      <Tabs className="min-w-0 flex-col" onValueChange={(value) => switchTab(value as StorageTab)} value={tab}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            <TabsTrigger value="files">{m.account_storage_tab_files()}</TabsTrigger>
            <TabsTrigger value="trash">{m.account_storage_tab_trash()}</TabsTrigger>
          </TabsList>
          <div className="flex items-center gap-2">
            {tab === 'files'
              ? (
                  <ToggleGroup
                    aria-label={m.account_storage_sort_label()}
                    className="gap-0.5 rounded-md bg-muted p-0.5"
                    onValueChange={(value) => {
                      if (!value) return
                      setFileSort(value as FileSort)
                      setPage(0)
                    }}
                    size="sm"
                    type="single"
                    value={fileSort}
                  >
                    {([['created_desc', m.account_storage_sort_newest()], ['size_desc', m.account_storage_sort_largest()]] as const).map(([value, label]) => (
                      <ToggleGroupItem
                        className="h-7 px-2.5 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground"
                        key={value}
                        value={value}
                      >
                        {label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                )
              : null}
            <Input
              aria-label={m.storage_search_label()}
              className="h-8 w-56 max-w-full max-sm:w-40"
              onChange={(event) => {
                setSearch(event.target.value)
                setPage(0)
              }}
              placeholder={m.storage_search_short_placeholder()}
              title={m.storage_search_placeholder()}
              value={search}
            />
            {tab === 'trash' && (usageQuery.data?.trashObjectCount ?? 0) > 0
              ? (
                  <Button
                    disabled={isBusy}
                    onClick={() => setPending('empty')}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {m.account_storage_empty_trash_button()}
                  </Button>
                )
              : null}
          </div>
        </div>

        {selected.length > 0
          ? (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-container-high px-3 py-2">
                <span className="text-sm text-foreground">
                  {m.account_storage_selection({ count: formatNumber(selected.length, locale) })}
                </span>
                <span className="flex-1" />
                {tab === 'trash'
                  ? (
                      <>
                        <Button disabled={isBusy} onClick={() => void restoreSelected()} size="sm" type="button" variant="outline">
                          {restoreMutation.isPending ? <Loader2 className="animate-spin" size={16} /> : <RotateCcw aria-hidden="true" />}
                          {m.account_storage_restore_button()}
                        </Button>
                        <Button disabled={isBusy} onClick={() => setPending('expire')} size="sm" type="button" variant="destructive">
                          {m.account_storage_expire_button()}
                        </Button>
                      </>
                    )
                  : (
                      <Button disabled={isBusy} onClick={() => setPending('delete')} size="sm" type="button" variant="destructive">
                        <Trash2 aria-hidden="true" />
                        {m.account_storage_delete_button()}
                      </Button>
                    )}
                <Button disabled={isBusy} onClick={() => setSelectedIds(new Set())} size="sm" type="button" variant="ghost">
                  {m.account_storage_clear_selection()}
                </Button>
              </div>
            )
          : null}

        <TabsContent className="mt-3 grid min-w-0 gap-3" value={tab}>
          <StorageObjectList
            emptyLabel={tab === 'trash' ? m.account_storage_trash_empty() : m.account_storage_files_empty()}
            isLoading={objectsQuery.isLoading}
            items={items}
            locale={locale}
            m={m}
            onInspect={(id) => setInspected(items.find((item) => item.id === id))}
            onSelect={toggleSelection}
            selectedIds={selectedIds}
          />

          {totalCount > PAGE_SIZE
            ? (
                <div className="flex items-center justify-end gap-2">
                  <span className="text-xs text-muted-foreground">
                    {m.storage_page_label({ page: page + 1, pageCount })}
                  </span>
                  <Button
                    disabled={page === 0}
                    onClick={() => setPage((current) => Math.max(0, current - 1))}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {m.storage_page_previous()}
                  </Button>
                  <Button
                    disabled={page + 1 >= pageCount}
                    onClick={() => setPage((current) => current + 1)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {m.storage_page_next()}
                  </Button>
                </div>
              )
            : null}
        </TabsContent>
      </Tabs>

      <StorageObjectUsageDialog
        locale={locale}
        m={m}
        object={inspected}
        onOpenChange={(open) => {
          if (!open) setInspected(undefined)
        }}
      />

      <AlertDialog
        onOpenChange={(open) => {
          if (!open && !isBusy) setPending(undefined)
        }}
        open={Boolean(pending)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending === 'delete'
                ? m.account_storage_delete_title({ count: formatNumber(selected.length, locale) })
                : pending === 'expire'
                  ? m.account_storage_expire_title({ count: formatNumber(selected.length, locale) })
                  : m.account_storage_empty_trash_title()}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending === 'delete'
                ? (usageQuery.data?.graceDays ?? 0) > 0
                    ? m.account_storage_delete_description({ days: usageQuery.data?.graceDays ?? 0 })
                    : m.account_storage_delete_description_immediate()
                : pending === 'expire'
                  ? m.account_storage_expire_description()
                  : m.account_storage_empty_trash_description()}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isBusy}>{m.storage_cancel()}</AlertDialogCancel>
            <AlertDialogAction
              disabled={isBusy}
              onClick={(event) => {
                event.preventDefault()
                void confirmPending()
              }}
              variant={pending === 'delete' ? 'default' : 'destructive'}
            >
              {isBusy ? <Loader2 className="animate-spin" size={16} /> : null}
              {m.storage_confirm()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
