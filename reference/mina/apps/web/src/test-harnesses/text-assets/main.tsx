import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { I18nProvider } from '../../app/i18n-provider'
import { AssetLibraryPage } from '../../features/assets/components/asset-library-page'
import { StyleChatComposer } from '../../features/series-studio/components/style/StyleChatComposer'
import { StyleProfileEditor } from '../../features/series-studio/components/style/StyleProfileEditor'
import { PromptField } from '../../features/workflow-canvas/forms/shared/PromptField'
import type { StyleDraft } from '../../features/series-studio/domain/style-document'
import '@mina/ui/globals.css'
import '../../app/styles.css'

const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
function Harness() {
  const [mode, setMode] = useState('library')
  const [prompt, setPrompt] = useState('A scene at dusk')
  const [chatOpen, setChatOpen] = useState(false)
  const [sent, setSent] = useState('')
  const [draft, setDraft] = useState<StyleDraft>({ summary: 'Cinematic', imagePrompt: 'Soft light\nFine grain', imageNegative: '', videoPrompt: 'Slow dolly movement', videoNegative: '', referenceNotes: '' })
  return <div className="flex h-dvh flex-col bg-background text-foreground">
    <nav className="flex gap-2 border-b border-border p-3">{['library', 'prompt', 'style'].map(value => <Button key={value} variant="ghost" onClick={() => setMode(value)}>{value}</Button>)}<Button onClick={() => setChatOpen(true)}>Style chat</Button></nav>
    <div className="min-h-0 flex-1 overflow-y-auto">{mode === 'library' ? <AssetLibraryPage /> : mode === 'prompt' ? <div className="mx-auto max-w-xl p-6"><PromptField value={prompt} onChange={setPrompt} /></div>
      : <div className="mx-auto max-w-3xl p-6"><StyleProfileEditor draft={draft} update={patch => setDraft(current => ({ ...current, ...patch }))} /></div>}</div>
    <Dialog open={chatOpen} onOpenChange={setChatOpen}><DialogContent aria-describedby={undefined} className="sm:max-w-2xl"><DialogHeader><DialogTitle>Style chat</DialogTitle></DialogHeader>
      <StyleChatComposer allowAttachments disabled={false} onSend={async (text, parts) => { setSent(JSON.stringify({ text, parts })) }} />
      <output data-testid="sent" className="whitespace-pre-wrap break-words text-xs">{sent}</output>
    </DialogContent></Dialog>
  </div>
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><I18nProvider><Harness /></I18nProvider></QueryClientProvider>)
