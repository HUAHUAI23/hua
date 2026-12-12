/** Real retention controls over synthetic settings. No API or database client. */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DEFAULT_RUNTIME_RETENTION_POLICY, type RuntimeRetentionView } from '@mina/contracts/modules/storage'
import { I18nProvider, useI18n } from '../app/i18n-provider'
import { writeStoredLocale } from '../app/locale-storage'
import { RuntimeRetentionEditor } from '../features/admin/components/AdminRuntimeRetentionPanel'
import { ExpiredDiagnosticsNotice } from '../components/ai/ExpiredRequestNotice'

declare global {
  interface Window {
    retentionFixture: { saved: RuntimeRetentionView[]; refresh(): void }
  }
}
const params = new URLSearchParams(location.search)
writeStoredLocale(params.get('locale') === 'en' ? 'en' : 'zh-Hans')
document.documentElement.classList.toggle('dark', params.get('theme') === 'dark')
window.retentionFixture = { saved: [], refresh() {} }
function Fixture() {
  const { messages: m, locale } = useI18n()
  const [view, setView] = useState<RuntimeRetentionView>({ policy: structuredClone(DEFAULT_RUNTIME_RETENTION_POLICY), revision: 0 })
  window.retentionFixture.refresh = () => setView(old => ({ ...old, revision: old.revision + 1 }))
  return <main className="mx-auto max-w-5xl p-4"><RuntimeRetentionEditor locale={locale} m={m} view={view} pending={false}
    onSave={(policy, expectedRevision, saved) => {
      const next = { policy, revision: expectedRevision + 1 }
      window.retentionFixture.saved.push(next); setView(next); saved(next)
    }} /><ExpiredDiagnosticsNotice m={m} /></main>
}
createRoot(document.getElementById('root')!).render(<I18nProvider><Fixture /></I18nProvider>)
