import { StorageManagerPanel } from '../../storage/components/storage-manager-panel'
import { useI18n } from '../../../app/i18n-provider'
import { AccountPageShell } from './account-page-shell'

export function StoragePanel() {
  const { messages: m } = useI18n()

  return (
    <AccountPageShell description={m.account_storage_description()} title={m.account_storage_title()}>
      <StorageManagerPanel />
    </AccountPageShell>
  )
}
