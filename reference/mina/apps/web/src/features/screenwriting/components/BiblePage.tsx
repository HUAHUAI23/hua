import * as uiMessages from '@mina/i18n/messages'
import { Link } from '@tanstack/react-router'
import { useI18n } from '../../../app/i18n-provider'
import { useScriptDocuments } from '../hooks/use-screenwriting'
import { ScriptCastPanel } from './ScriptCastPanel'

/** Character records are independent of the author's document notation. */
export function BiblePage({ scriptId }: { scriptId: string }) {
  const { locale } = useI18n()
  const documents = useScriptDocuments(scriptId)
  return <main className="mx-auto max-w-5xl space-y-6 p-8">
    <Link to="/script/$scriptId" params={{ scriptId }}>{uiMessages.ui_back_to_writing({}, { locale })}</Link>
    <ScriptCastPanel scriptId={scriptId} documents={documents.data ?? []} zh={locale === 'zh-Hans'} />
  </main>
}
