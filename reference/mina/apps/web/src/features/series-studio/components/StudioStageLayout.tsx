import type { ReactNode } from 'react'
import { FileText, MessageSquare } from 'lucide-react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { useMessages } from '../../../app/i18n-provider'

export type StudioPane = 'conversation' | 'result'

/** Keep both surfaces mounted: switching views must preserve drafts and scroll positions. */
export function StudioStageLayout({ children, conversation, pane, onPaneChange, resultLabel }: {
  children: ReactNode
  conversation: ReactNode
  pane: StudioPane
  onPaneChange(pane: StudioPane): void
  resultLabel: string
}) {
  const m = useMessages()
  return <Tabs value={pane} onValueChange={value => onPaneChange(value as StudioPane)} className="min-h-0 min-w-0 flex-1 flex-col gap-0">
    <div className="shrink-0 border-b border-border px-3 py-2 md:hidden">
      <TabsList aria-label={m.studio_workspace_views()} className="h-8 w-full">
        <TabsTrigger value="conversation"><MessageSquare aria-hidden="true" />{m.studio_conversation_tab()}</TabsTrigger>
        <TabsTrigger value="result"><FileText aria-hidden="true" />{resultLabel}</TabsTrigger>
      </TabsList>
    </div>
    <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] gap-4 p-3 md:grid-cols-2 md:gap-5 md:p-4">
      <TabsContent forceMount value="conversation" data-testid="studio-conversation-pane" className="hidden min-h-0 min-w-0 flex-col overflow-hidden data-[state=active]:flex md:flex">
        {conversation}
      </TabsContent>
      <TabsContent forceMount value="result" data-testid="studio-result-pane" className="hidden min-h-0 min-w-0 flex-col overflow-hidden data-[state=active]:flex md:flex">
        {children}
      </TabsContent>
    </div>
  </Tabs>
}
