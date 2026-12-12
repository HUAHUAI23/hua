import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PaginationState } from '@tanstack/react-table'
import type {
  AdminPricingModel,
  AdminPricingRule,
  AdminPricingRuleListQuery,
  CreateAdminPricingRuleInput,
  PricingRuleState,
  UpdateAdminPricingRuleInput,
} from '@mina/contracts/modules/admin'
import type { PricingSubjectKind } from '@mina/contracts/modules/pricing'
import type { BillingMetric } from '@mina/contracts/modules/tasks'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useAuth } from '../../auth/components/auth-provider'
import { useAdminPricingModels, useAdminPricingMutations, useAdminPricingRules } from '../hooks/use-admin-pricing'
import { useDebouncedFilter } from '../hooks/use-debounced-filter'
import {
  allFilterValue,
} from '../domain/admin-user-domain'
import {
  emptyAdminPricingFilters,
  modelIdentity,
  providerOptions,
  type AdminPricingFilterKey,
  type AdminPricingFilterState,
} from '../domain/admin-pricing-domain'
import { AdminPageShell } from './AdminPageShell'
import { AdminPricingCoverage } from './AdminPricingCoverage'
import { AdminPricingFilters } from './AdminPricingFilters'
import { AdminPricingRuleDialog, type AdminPricingDialogSeed } from './AdminPricingRuleDialog'
import { AdminPricingTable, type AdminPricingAction } from './AdminPricingTable'

const pageSize = 20

/**
 * The platform price book. Pricing is not only a billing number here: a model
 * with no live rule is not offered by any picker in the product, so this page
 * leads with coverage — which models are unpriced, and therefore off — and puts
 * the rule table underneath it.
 */
export function AdminPricingPanel() {
  const { locale, messages: m } = useI18n()
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'

  const [filters, setFilters] = useState<AdminPricingFilterState>(emptyAdminPricingFilters)
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize })
  const [seed, setSeed] = useState<AdminPricingDialogSeed | undefined>(undefined)
  const [pendingDelete, setPendingDelete] = useState<AdminPricingRule | undefined>(undefined)
  const debouncedSearch = useDebouncedFilter(filters.search)

  const query = useMemo<AdminPricingRuleListQuery>(() => ({
    limit: pagination.pageSize,
    offset: pagination.pageIndex * pagination.pageSize,
    sort: filters.sort,
    ...(debouncedSearch ? { search: debouncedSearch } : {}),
    ...(filters.taskKind ? { taskKind: filters.taskKind as PricingSubjectKind } : {}),
    ...(filters.provider ? { provider: filters.provider } : {}),
    ...(filters.billingMetric ? { billingMetric: filters.billingMetric as BillingMetric } : {}),
    ...(filters.state ? { state: filters.state as PricingRuleState } : {}),
  }), [
    debouncedSearch,
    filters.billingMetric,
    filters.provider,
    filters.sort,
    filters.state,
    filters.taskKind,
    pagination.pageIndex,
    pagination.pageSize,
  ])

  const rulesQuery = useAdminPricingRules(query, isAdmin)
  const modelsQuery = useAdminPricingModels(isAdmin)
  const mutations = useAdminPricingMutations()

  // A narrowed filter can leave the operator past the last page of the new result.
  useEffect(() => {
    setPagination((current) => (current.pageIndex === 0 ? current : { ...current, pageIndex: 0 }))
  }, [debouncedSearch, filters.billingMetric, filters.provider, filters.sort, filters.state, filters.taskKind])

  const models = modelsQuery.data?.items ?? []
  const rules = rulesQuery.data?.items ?? []
  const uncovered = useMemo(
    () => models.filter((model) => model.activeRuleCount === 0),
    [models],
  )
  const providers = useMemo(() => providerOptions(models, rules), [models, rules])

  const updateFilter = (key: AdminPricingFilterKey, value: string) => {
    setFilters((current) => ({ ...current, [key]: value === allFilterValue ? '' : value }))
  }

  const closeDialog = () => {
    setSeed(undefined)
    mutations.create.reset()
    mutations.update.reset()
  }

  // Stable, because the table memoizes its column definitions on this callback.
  const openAction = useCallback((action: AdminPricingAction, rule: AdminPricingRule) => {
    if (action === 'delete') {
      setPendingDelete(rule)
      return
    }
    setSeed({ mode: action === 'duplicate' ? 'duplicate' : 'edit', rule })
  }, [])

  const priceModel = (model: AdminPricingModel) => setSeed({ mode: 'create', model })

  const activeMutation = seed?.mode === 'edit' ? mutations.update : mutations.create

  return (
    <AdminPageShell
      description={m.admin_pricing_description()}
      title={m.admin_pricing_title()}
    >
      <AdminPricingCoverage
        locale={locale}
        m={m}
        onPriceModel={priceModel}
        summary={rulesQuery.data?.summary}
        uncovered={uncovered}
      />

      <section className="overflow-hidden rounded-md border border-border bg-surface-container-lowest">
        <AdminPricingFilters
          actions={<Button onClick={() => setSeed({ mode: 'create' })} size="sm" type="button"><Plus aria-hidden="true" />{m.admin_pricing_new()}</Button>}
          filters={filters}
          m={m}
          onReset={() => setFilters(emptyAdminPricingFilters)}
          onUpdate={updateFilter}
          providers={providers}
        />
        <AdminPricingTable
          {...(rulesQuery.isError
            ? { errorMessage: getErrorMessage(rulesQuery.error, m.admin_pricing_list_error()) }
            : {})}
          isFetching={rulesQuery.isFetching}
          isLoading={rulesQuery.isLoading}
          items={rules}
          locale={locale}
          m={m}
          onAction={openAction}
          onPaginationChange={setPagination}
          pagination={pagination}
          totalCount={rulesQuery.data?.totalCount ?? 0}
        />
      </section>

      <AdminPricingRuleDialog
        {...(activeMutation.isError
          ? { errorMessage: getErrorMessage(activeMutation.error, m.admin_action_error()) }
          : {})}
        isPending={activeMutation.isPending}
        locale={locale}
        m={m}
        models={models}
        onClose={closeDialog}
        onCreate={(input: CreateAdminPricingRuleInput) => {
          mutations.create.mutate(input, {
            onSuccess: () => {
              toast.success(m.admin_action_success())
              closeDialog()
            },
          })
        }}
        onUpdate={(ruleId: string, input: UpdateAdminPricingRuleInput) => {
          mutations.update.mutate({ input, ruleId }, {
            onSuccess: () => {
              toast.success(m.admin_action_success())
              closeDialog()
            },
          })
        }}
        seed={seed}
      />

      <DeletePricingRuleDialog
        {...(mutations.remove.isError
          ? { errorMessage: getErrorMessage(mutations.remove.error, m.admin_action_error()) }
          : {})}
        isPending={mutations.remove.isPending}
        m={m}
        onClose={() => {
          setPendingDelete(undefined)
          mutations.remove.reset()
        }}
        onConfirm={() => {
          if (!pendingDelete) {
            return
          }
          mutations.remove.mutate(pendingDelete.id, {
            onSuccess: () => {
              toast.success(m.admin_action_success())
              setPendingDelete(undefined)
            },
          })
        }}
        rule={pendingDelete}
      />
    </AdminPageShell>
  )
}

function DeletePricingRuleDialog({
  errorMessage,
  isPending,
  m,
  onClose,
  onConfirm,
  rule,
}: {
  errorMessage?: string
  isPending: boolean
  m: ReturnType<typeof useI18n>['messages']
  onClose(): void
  onConfirm(): void
  rule: AdminPricingRule | undefined
}) {
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open={Boolean(rule)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{m.admin_pricing_delete_title()}</DialogTitle>
          <DialogDescription>{m.admin_pricing_delete_description()}</DialogDescription>
        </DialogHeader>

        {rule ? (
          <p className="m-0 rounded-md bg-muted px-3 py-2 font-mono text-caption text-foreground-secondary">
            {modelIdentity(rule)}
            {rule.pricingKey ? ` · ${rule.pricingKey}` : ''}
          </p>
        ) : null}

        {errorMessage ? (
          <p className="m-0 rounded-md bg-destructive/10 px-3 py-2 text-caption text-destructive">
            {errorMessage}
          </p>
        ) : null}

        <DialogFooter>
          <Button onClick={onClose} type="button" variant="outline">
            {m.admin_dialog_cancel()}
          </Button>
          <Button disabled={isPending} onClick={onConfirm} type="button" variant="destructive">
            {m.admin_pricing_delete_submit()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
