import { useState } from 'react'
import {
  RUNTIME_RETENTION_READINESS, type RuntimeRetentionCategory, type RuntimeRetentionPolicy, type RuntimeRetentionView,
} from '@mina/contracts/modules/storage'
import type { MinaLocale } from '@mina/i18n'
import { ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Switch } from '@mina/ui/components/switch'
import { Label } from '@mina/ui/components/label'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { SettingsRow, SettingsSection } from '../../../components/settings/settings-rows'
import { StorageAdvancedSettings, StorageDurationField, StoragePolicySaveBar } from './storage-policy-controls'
import type { WebMessages } from '../../../lib/i18n-messages'
import { getErrorMessage } from '../../../lib/http'
import { formatDateTime } from '../domain/admin-user-domain'
import { useRuntimeRetention, useRuntimeRetentionMutation, useRuntimeRetentionPreview, useRuntimeRetentionRuns } from '../hooks/use-admin-storage'

const categories = Object.keys(RUNTIME_RETENTION_READINESS) as RuntimeRetentionCategory[]

const labels = (m: WebMessages): Record<RuntimeRetentionCategory, string> => ({
  processEvents: m.admin_retention_process_events(), keyEvents: m.admin_retention_key_events(),
  successfulDiagnostics: m.admin_retention_success_diagnostics(), failedDiagnostics: m.admin_retention_failure_diagnostics(),
  callRequests: m.admin_retention_call_requests(), temporaryText: m.admin_retention_temporary_text(),
  proposalCopies: m.admin_retention_proposals(), checkpoints: m.admin_retention_checkpoints(),
  documentHistory: m.admin_retention_document_history(), autosaveSessions: m.admin_retention_autosave_sessions(),
  validationChecks: m.admin_retention_validation_checks(),
  cleanupAudit: m.admin_retention_audit(),
})

export function AdminRuntimeRetentionPanel({ locale, m }: { locale: MinaLocale; m: WebMessages }) {
  const query = useRuntimeRetention()
  const preview = useRuntimeRetentionPreview()
  const runs = useRuntimeRetentionRuns()
  const mutation = useRuntimeRetentionMutation()
  if (query.isError && !query.data) return <section className="grid gap-2 py-4">
    <p className="m-0 text-sm text-muted-foreground" role="status">{m.admin_retention_load_error()}</p>
    <Button className="w-fit" onClick={() => { void query.refetch() }} size="sm" variant="outline">{m.admin_retention_retry()}</Button>
  </section>
  if (!query.data) return <Skeleton className="h-40 w-full rounded-md" />
  return <RuntimeRetentionEditor
    locale={locale} m={m} pending={mutation.isPending} view={query.data}
    onSave={(policy, expectedRevision, saved) => mutation.mutate({ policy, expectedRevision }, {
      onSuccess: (view) => { saved(view); toast.success(m.admin_storage_policy_saved()) },
      onError: (error) => toast.error(getErrorMessage(error, m.admin_storage_policy_error())),
    })}
    preview={<div className="grid gap-1 text-xs text-muted-foreground" aria-live="polite">
      <span>{preview.data ? m.admin_retention_preview({ count: preview.data.callRequests + preview.data.cleanupAudit + preview.data.processEvents + preview.data.keyEvents + preview.data.temporaryText + preview.data.successfulDiagnostics + preview.data.failedDiagnostics + preview.data.checkpoints + preview.data.proposalCopies + preview.data.documentHistory + preview.data.validationChecks })
        : preview.isError ? m.admin_retention_preview_error() : m.admin_retention_preview_loading()}</span>
      {runs.data?.items[0] ? <span>{m.admin_retention_last_run({ date: formatDateTime(runs.data.items[0].finishedAt, locale) ?? '' })}</span> : null}
    </div>}
  />
}

/** Draft and CAS revision stay together during background refetches. */
export function RuntimeRetentionEditor({ view, locale, m, pending, onSave, preview }: {
  view: RuntimeRetentionView; locale: MinaLocale; m: WebMessages; pending: boolean
  onSave(policy: RuntimeRetentionPolicy, revision: number, saved: (view: RuntimeRetentionView) => void): void
  preview?: import('react').ReactNode
}) {
  const [base, setBase] = useState(view)
  const [draft, setDraft] = useState(view.policy)
  const dirty = JSON.stringify(draft) !== JSON.stringify(base.policy)
  const names = labels(m)
  const change = (next: RuntimeRetentionPolicy) => setDraft(next)
  const stale = base.revision !== view.revision
  return <div className="grid w-full min-w-0 max-w-4xl gap-5">
    <div className="flex items-start gap-2 rounded-md bg-muted px-3 py-2.5 text-xs leading-5 text-muted-foreground">
      <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" /><span>{m.admin_retention_protection()}</span>
    </div>
    <SettingsSection title={m.admin_retention_title()} description={m.admin_retention_description()}>
      {categories.map(category => {
        const rule = draft.rules[category], ready = RUNTIME_RETENTION_READINESS[category]
        const update = (next: Partial<typeof rule>) => change({ ...draft, rules: { ...draft.rules, [category]: { ...rule, ...next } } })
        return <SettingsRow key={category} label={<span className="flex flex-wrap items-center gap-2">
          {names[category]}{!ready ? <Badge className="text-muted-foreground" variant="secondary">{m.admin_retention_protected()}</Badge> : null}
        </span>} description={category === 'callRequests' ? m.admin_retention_requests_hint()
          : category === 'checkpoints' ? m.admin_retention_checkpoints_hint()
          : category === 'proposalCopies' ? m.admin_retention_proposals_hint()
          : category === 'documentHistory' ? m.admin_retention_document_history_hint()
          : category === 'autosaveSessions' ? m.admin_retention_autosave_sessions_hint()
          : category === 'validationChecks' ? m.admin_retention_validation_checks_hint()
          : category === 'successfulDiagnostics' || category === 'failedDiagnostics' ? m.admin_retention_diagnostics_hint()
          : category === 'temporaryText' ? m.admin_retention_temporary_text_hint()
          : category === 'cleanupAudit' ? m.admin_retention_audit_hint()
            : category === 'processEvents' || category === 'keyEvents' ? m.admin_retention_events_hint() : m.admin_retention_dependency_hint()}>
          <div className="grid justify-items-start gap-2 @2xl:justify-items-end">
            <StorageDurationField key={base.revision} id={`retention-${category}`} label={names[category]} m={m}
              allowForever value={rule.days} onChange={days => update({ days })} />
            {ready ? <label className="flex items-center gap-2 text-xs text-muted-foreground" htmlFor={`retention-enabled-${category}`}>
              <Switch aria-label={`${names[category]} · ${m.admin_retention_auto()}`} id={`retention-enabled-${category}`} checked={rule.enabled} onCheckedChange={enabled => update({ enabled })} />
              {m.admin_retention_auto()}
            </label> : null}
          </div>
        </SettingsRow>
      })}
    </SettingsSection>
    <StorageAdvancedSettings title={m.admin_retention_schedule()}>
      {([
        ['intervalMinutes', m.admin_retention_interval(), m.admin_retention_minutes(), 1, 1440],
        ['batchSize', m.admin_retention_batch(), m.admin_retention_records(), 1, 1000],
        ['budgetSeconds', m.admin_retention_budget(), m.admin_retention_seconds(), 1, 30],
      ] as const).map(([key, label, suffix, min, max]) => <div className="grid gap-1.5" key={key}>
        <Label className="text-xs text-muted-foreground" htmlFor={`retention-${key}`}>{label}</Label>
        <NumberStepper ariaLabel={label} id={`retention-${key}`} min={min} max={max} suffix={suffix} value={draft[key]}
          onChange={value => change({ ...draft, [key]: value ?? min })} />
      </div>)}
    </StorageAdvancedSettings>
    <p className="m-0 text-xs leading-5 text-muted-foreground">{m.admin_retention_save_hint()}</p>
    {base.effectiveAt ? <p className="m-0 text-xs text-muted-foreground">{m.admin_retention_effective({ date: formatDateTime(base.effectiveAt, locale) ?? '' })}</p> : null}
    <StoragePolicySaveBar m={m} dirty={dirty} pending={pending} stale={stale}
      onReset={() => { setBase(view); setDraft(view.policy) }}
      onSave={() => onSave(draft, base.revision, saved => { setBase(saved); setDraft(saved.policy) })}>
      {preview}
    </StoragePolicySaveBar>
  </div>
}
