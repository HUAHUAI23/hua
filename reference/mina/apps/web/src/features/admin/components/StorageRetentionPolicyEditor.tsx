import { useState } from 'react'
import type { StorageRetentionPolicy, StorageRetentionPolicyView } from '@mina/contracts/modules/storage'
import type { MinaLocale } from '@mina/i18n'
import { Switch } from '@mina/ui/components/switch'
import { Label } from '@mina/ui/components/label'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { SettingsRow, SettingsSection } from '../../../components/settings/settings-rows'
import type { WebMessages } from '../../../lib/i18n-messages'
import { formatDateTime } from '../domain/admin-user-domain'
import { StorageAdvancedSettings, StorageDurationField, StoragePolicySaveBar } from './storage-policy-controls'

/** Keep the draft tied to the revision it edits, including during background refetches. */
export function StorageRetentionPolicyEditor({ view, locale, m, pending, onSave }: {
  view: StorageRetentionPolicyView
  locale: MinaLocale
  m: WebMessages
  pending: boolean
  onSave(policy: StorageRetentionPolicy, revision: number, saved: (view: StorageRetentionPolicyView) => void): void
}) {
  const [base, setBase] = useState(view)
  const [draft, setDraft] = useState(view.policy)
  const dirty = JSON.stringify(draft) !== JSON.stringify(base.policy)
  const stale = base.revision !== view.revision
  const change = (patch: Partial<StorageRetentionPolicy>) => setDraft(current => ({ ...current, ...patch }))
  const reset = () => { setBase(view); setDraft(view.policy) }

  return <div className="grid min-w-0 gap-6">
    <SettingsSection title={m.admin_storage_policy_title()} description={m.admin_storage_policy_description()}>
      <SettingsRow label={m.admin_storage_policy_auto()} description={m.admin_storage_policy_auto_hint()}>
        <Switch aria-label={m.admin_storage_policy_auto()} checked={draft.autoPurgeEnabled} onCheckedChange={autoPurgeEnabled => change({ autoPurgeEnabled })} />
      </SettingsRow>
      <SettingsRow label={m.admin_storage_policy_grace_days()} description={m.admin_storage_policy_grace_hint()}>
        <StorageDurationField id="storage-grace-days" label={m.admin_storage_policy_grace_days()} m={m}
          value={draft.trashGraceDays} min={0} max={365} presets={[0, 7, 15, 30, 60, 90]}
          onChange={value => { if (typeof value === 'number') change({ trashGraceDays: value }) }} />
      </SettingsRow>
      <SettingsRow label={m.admin_storage_policy_purge_days()} description={m.admin_storage_policy_purge_hint()}>
        <StorageDurationField id="storage-purge-days" label={m.admin_storage_policy_purge_days()} m={m}
          value={draft.purgeAfterDays} min={0} presets={[0, 7, 15, 30, 90]}
          onChange={value => { if (typeof value === 'number') change({ purgeAfterDays: value }) }} />
      </SettingsRow>
      <SettingsRow label={m.admin_storage_policy_trash_ratio()} description={m.admin_storage_policy_trash_ratio_hint()}>
        <NumberStepper ariaLabel={m.admin_storage_policy_trash_ratio()} className="w-36" id="storage-trash-ratio"
          value={draft.maxTrashRatio} min={0} max={10} step={0.5} precision={1}
          onChange={value => change({ maxTrashRatio: value ?? 0 })} />
      </SettingsRow>
    </SettingsSection>

    <SettingsSection title={m.admin_storage_overage_title()} description={m.admin_storage_overage_description()}>
      <SettingsRow label={m.admin_storage_overage_auto()} description={m.admin_storage_overage_auto_hint()}>
        <Switch aria-label={m.admin_storage_overage_auto()} checked={draft.overageCleanupEnabled} onCheckedChange={overageCleanupEnabled => change({ overageCleanupEnabled })} />
      </SettingsRow>
      <SettingsRow label={m.admin_storage_overage_grace()} description={m.admin_storage_overage_grace_hint()}>
        <StorageDurationField id="storage-overage-grace" label={m.admin_storage_overage_grace()} m={m}
          value={draft.overageGraceDays} max={365} presets={[7, 15, 30, 60]} disabled={!draft.overageCleanupEnabled}
          onChange={value => { if (typeof value === 'number') change({ overageGraceDays: value }) }} />
      </SettingsRow>
      <SettingsRow label={m.admin_storage_overage_restore()} description={m.admin_storage_overage_restore_hint()}>
        <StorageDurationField id="storage-overage-restore" label={m.admin_storage_overage_restore()} m={m}
          value={draft.overageRestoreDays} max={365} presets={[7, 15, 30]} disabled={!draft.overageCleanupEnabled}
          onChange={value => { if (typeof value === 'number') change({ overageRestoreDays: value }) }} />
      </SettingsRow>
    </SettingsSection>

    <StorageAdvancedSettings title={m.admin_storage_advanced()}>
      <div className="grid gap-2">
        <Label className="text-xs text-muted-foreground" htmlFor="storage-batch-size">{m.admin_storage_policy_batch()}</Label>
        <NumberStepper ariaLabel={m.admin_storage_policy_batch()} id="storage-batch-size" min={1} max={5000}
          value={draft.sweepBatchSize} onChange={value => change({ sweepBatchSize: value ?? 1 })} />
      </div>
    </StorageAdvancedSettings>

    <StoragePolicySaveBar m={m} dirty={dirty} pending={pending} stale={stale} onReset={reset}
      onSave={() => onSave(draft, base.revision, saved => { setBase(saved); setDraft(saved.policy) })}>
      <span>{base.source === 'default' ? m.admin_storage_policy_source_default() : formatDateTime(base.updatedAt, locale)}</span>
    </StoragePolicySaveBar>
  </div>
}
