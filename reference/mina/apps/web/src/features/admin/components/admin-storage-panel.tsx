import { useEffect, useMemo, useState } from 'react'
import type { PaginationState } from '@tanstack/react-table'
import type {
  AdminStorageObjectListQuery,
  AdminUserSummary,
} from '@mina/contracts/modules/admin'
import type {
  MediaObjectKind,
  MediaObjectOrigin,
  MediaObjectPurpose,
  MediaObjectStatus,
} from '@mina/contracts/modules/media/media-object'
import { HardDrive } from 'lucide-react'
import { formatNumber } from '@mina/i18n'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import {
  useAdminStorageObjectAction,
  useAdminUserStorageObjects,
  useAdminUserStorageOverview,
  useAdminUserStorageQuotaMutation,
} from '../hooks/use-admin-storage'
import { useAdminUserDetail } from '../hooks/use-admin-users'
import { useDebouncedFilter } from '../hooks/use-debounced-filter'
import {
  emptyAdminStorageFilters,
  type AdminStorageFilterKey,
  type AdminStorageFilterState,
} from '../../storage/domain/storage-domain'
import { AdminPageShell } from './AdminPageShell'
import { AdminStorageCleanupPanel } from './AdminStorageCleanupPanel'
import { AdminRuntimeRetentionPanel } from './AdminRuntimeRetentionPanel'
import { AdminStorageOrphanCard } from './AdminStorageOrphanCard'
import {
  AdminStorageObjectActionDialog,
  type AdminStorageAction,
} from './AdminStorageObjectActionDialog'
import { AdminStorageFilters } from './AdminStorageFilters'
import { AdminStorageObjectsTable } from './AdminStorageObjectsTable'
import { AdminStorageQuotaCard } from './AdminStorageQuotaCard'
import { AdminStorageQuotaDialog } from './AdminStorageQuotaDialog'
import { AdminUserPicker } from './AdminUserPicker'

const pageSize = 25
const megabyte = 1024 * 1024

type AdminStorageTab = 'accounts' | 'cleanup' | 'runtime'

interface AdminStoragePanelProps {
  /** From the route's `userId` search param, so the page is deep-linkable. */
  initialUserId?: string | undefined
  onUserChange(userId: string | undefined): void
}

/** Account usage and quota, with previews served through the administrator content route. */
export function AdminStoragePanel({ initialUserId, onUserChange }: AdminStoragePanelProps) {
  const { locale, messages: m } = useI18n()
  const [pickedUser, setPickedUser] = useState<AdminUserSummary | undefined>(undefined)
  const [userId, setUserId] = useState<string | undefined>(initialUserId)
  const [filters, setFilters] = useState<AdminStorageFilterState>(emptyAdminStorageFilters)
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize })
  const [isQuotaOpen, setQuotaOpen] = useState(false)
  const [tab, setTab] = useState<AdminStorageTab>('accounts')
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<string>>(new Set(['accounts']))
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set())
  const [pendingAction, setPendingAction] = useState<AdminStorageAction | undefined>(undefined)
  const debouncedSearch = useDebouncedFilter(filters.search)

  // A deep link carries an id, not a user; the picker still has to render the
  // person, so an id the operator did not pick here is resolved on arrival.
  const linkedUserQuery = useAdminUserDetail(pickedUser || !userId ? undefined : userId)
  const selectedUser = pickedUser?.id === userId ? pickedUser : linkedUserQuery.data?.user

  const query = useMemo<AdminStorageObjectListQuery>(() => ({
    includeDeleted: false,
    limit: pagination.pageSize,
    offset: pagination.pageIndex * pagination.pageSize,
    sort: filters.sort,
    state: filters.state,
    ...(debouncedSearch ? { search: debouncedSearch } : {}),
    ...(filters.kind ? { kind: filters.kind as MediaObjectKind } : {}),
    ...(filters.origin ? { origin: filters.origin as MediaObjectOrigin } : {}),
    ...(filters.purpose ? { purpose: filters.purpose as MediaObjectPurpose } : {}),
    ...(filters.status ? { status: filters.status as MediaObjectStatus } : {}),
    ...(Number(filters.minBytes) > 0 ? { minBytes: Math.round(Number(filters.minBytes) * megabyte) } : {}),
  }), [
    debouncedSearch,
    filters.kind,
    filters.minBytes,
    filters.origin,
    filters.purpose,
    filters.sort,
    filters.state,
    filters.status,
    pagination.pageIndex,
    pagination.pageSize,
  ])

  const overviewQuery = useAdminUserStorageOverview(userId)
  const objectsQuery = useAdminUserStorageObjects(userId, query)
  const quotaMutation = useAdminUserStorageQuotaMutation(userId)

  // A narrowed filter, or a different account, can leave the operator past the
  // last page of the new result.
  useEffect(() => {
    setPagination((current) => (current.pageIndex === 0 ? current : { ...current, pageIndex: 0 }))
  }, [
    debouncedSearch,
    filters.kind,
    filters.minBytes,
    filters.origin,
    filters.purpose,
    filters.sort,
    filters.state,
    filters.status,
    userId,
  ])

  const selectUser = (user: AdminUserSummary | undefined) => {
    setPickedUser(user)
    setUserId(user?.id)
    setSelectedIds(new Set())
    onUserChange(user?.id)
  }

  const objectAction = useAdminStorageObjectAction(userId)
  const items = objectsQuery.data?.items ?? []
  const selected = items.filter((item) => selectedIds.has(item.id))
  const selectedCount = selected.length
  // Only offer what the selection can actually do: restoring a live file and
  // binning one that is already binned are both no-ops that read as failures.
  const canDelete = selected.some((item) => item.lifecycleState === 'live')
  const canRestore = selected.some((item) => item.lifecycleState === 'trashed')
  const canExpire = canRestore

  const toggleRow = (id: string, selected: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (selected) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const toggleAll = (selected: boolean) => {
    setSelectedIds(selected
      ? new Set(items.filter((item) => item.lifecycleState !== 'purged').map((item) => item.id))
      : new Set())
  }

  const confirmObjectAction = (reason: string) => {
    if (!pendingAction) return
    objectAction.mutate(
      {
        action: pendingAction,
        ids: selected.map((item) => item.id),
        ...(reason ? { reason } : {}),
      },
      {
        onSuccess: (result) => {
          setPendingAction(undefined)
          setSelectedIds(new Set())
          objectAction.reset()
          toast.success(m.admin_storage_object_action_success({
            count: formatNumber(result.affectedCount, locale),
          }))
        },
      },
    )
  }

  const updateFilter = <K extends AdminStorageFilterKey>(key: K, value: AdminStorageFilterState[K]) => {
    setFilters((current) => ({ ...current, [key]: value }))
  }

  return (
    <AdminPageShell description={m.storage_description()} title={m.storage_title()}>
      <Tabs className="gap-5" onValueChange={(value) => {
        setTab(value as AdminStorageTab)
        setVisitedTabs(current => new Set([...current, value]))
      }} value={tab}>
        <TabsList>
          <TabsTrigger value="accounts">{m.admin_storage_tab_accounts()}</TabsTrigger>
          <TabsTrigger value="cleanup">{m.admin_storage_tab_cleanup()}</TabsTrigger>
          <TabsTrigger value="runtime">{m.admin_storage_tab_runtime()}</TabsTrigger>
        </TabsList>
        <TabsContent className="data-[state=inactive]:hidden" forceMount value="cleanup">
          {visitedTabs.has('cleanup') ? <AdminStorageCleanupPanel locale={locale} m={m} {...(userId ? { scopedUserId: userId } : {})} /> : null}
        </TabsContent>
        <TabsContent className="data-[state=inactive]:hidden" forceMount value="runtime">
          {visitedTabs.has('runtime') ? <AdminRuntimeRetentionPanel locale={locale} m={m} /> : null}
        </TabsContent>
        <TabsContent className="grid gap-5 data-[state=inactive]:hidden" forceMount value="accounts">
          <section className="overflow-hidden rounded-md border border-border bg-surface-container-lowest">
            <AdminUserPicker locale={locale} m={m} onSelect={selectUser} selected={selectedUser} />

            {userId ? null : (
              <div className="grid justify-items-center gap-2 px-4 py-14 text-center">
                <HardDrive aria-hidden="true" className="size-5 text-foreground-quaternary" strokeWidth={1.75} />
                <p className="m-0 text-sm font-medium text-foreground">{m.storage_select_prompt_title()}</p>
                <p className="m-0 max-w-sm text-sm text-muted-foreground">
                  {m.storage_select_prompt_description()}
                </p>
              </div>
            )}
          </section>

          {!userId ? null : overviewQuery.isError ? (
            <p className="m-0 rounded-md border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              {getErrorMessage(overviewQuery.error, m.storage_overview_error())}
            </p>
          ) : (
            <>
              <AdminStorageQuotaCard
                isLoading={overviewQuery.isLoading}
                locale={locale}
                m={m}
                onEditQuota={() => setQuotaOpen(true)}
                overview={overviewQuery.data}
              />

              <section className="overflow-hidden rounded-md border border-border bg-surface-container-lowest">
                <AdminStorageFilters
                  filters={filters}
                  m={m}
                  onReset={() => setFilters(emptyAdminStorageFilters)}
                  onUpdate={updateFilter}
                />

                {selectedCount === 0 ? null : (
                  <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface-container-high px-4 py-2">
                    <span className="text-sm text-foreground">
                      {m.account_storage_selection({ count: formatNumber(selectedCount, locale) })}
                    </span>
                    <span className="flex-1" />
                    {canRestore ? (
                      <Button onClick={() => setPendingAction('restore')} size="sm" type="button" variant="outline">
                        {m.admin_storage_object_restore()}
                      </Button>
                    ) : null}
                    {canDelete ? (
                      <Button onClick={() => setPendingAction('delete')} size="sm" type="button" variant="outline">
                        {m.admin_storage_object_delete()}
                      </Button>
                    ) : null}
                    {canExpire ? (
                      <Button onClick={() => setPendingAction('expire')} size="sm" type="button" variant="destructive">
                        {m.admin_storage_object_expire()}
                      </Button>
                    ) : null}
                    <Button onClick={() => setSelectedIds(new Set())} size="sm" type="button" variant="ghost">
                      {m.account_storage_clear_selection()}
                    </Button>
                  </div>
                )}

                <AdminStorageObjectsTable
                  userId={userId}
                  {...(objectsQuery.isError
                    ? { errorMessage: getErrorMessage(objectsQuery.error, m.storage_table_error()) }
                    : {})}
                  isFetching={objectsQuery.isFetching}
                  isLoading={objectsQuery.isLoading}
                  items={items}
                  locale={locale}
                  m={m}
                  onPaginationChange={setPagination}
                  onToggleAll={toggleAll}
                  onToggleRow={toggleRow}
                  pagination={pagination}
                  selectedIds={selectedIds}
                  totalBytes={objectsQuery.data?.totalBytes ?? 0}
                  totalCount={objectsQuery.data?.totalCount ?? 0}
                />
              </section>

              <AdminStorageOrphanCard locale={locale} m={m} userId={userId} />
            </>
          )}
        </TabsContent>
      </Tabs>

      <AdminStorageObjectActionDialog
        action={pendingAction}
        count={selectedCount}
        {...(objectAction.isError
          ? { errorMessage: getErrorMessage(objectAction.error, m.admin_storage_object_action_error()) }
          : {})}
        isPending={objectAction.isPending}
        m={m}
        onCancel={() => {
          setPendingAction(undefined)
          objectAction.reset()
        }}
        onConfirm={confirmObjectAction}
      />

      <AdminStorageQuotaDialog
        {...(quotaMutation.isError
          ? { errorMessage: getErrorMessage(quotaMutation.error, m.storage_quota_error()) }
          : {})}
        isPending={quotaMutation.isPending}
        locale={locale}
        m={m}
        onClose={() => {
          setQuotaOpen(false)
          quotaMutation.reset()
        }}
        onSubmit={(input) => quotaMutation.mutate(input, {
          onSuccess: () => {
            toast.success(m.storage_quota_success())
            setQuotaOpen(false)
          },
        })}
        open={isQuotaOpen}
        overview={overviewQuery.data}
      />
    </AdminPageShell>
  )
}
