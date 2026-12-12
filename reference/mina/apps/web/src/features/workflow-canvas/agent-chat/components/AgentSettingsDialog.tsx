import { useMemo } from 'react'
import { X } from 'lucide-react'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { ContextSettingsSection } from '../../../agent-settings/components/ContextSettingsSection'
import { PromptPackagesSection } from '../../../agent-settings/components/PromptPackagesSection'
import { GenerationProfileSection } from '../../../agent-settings/components/agent-settings-page'
import { GenerationLayerEditor } from '../../../agent-settings/components/GenerationLayerEditor'
import { useCanvasStore } from '../../store/canvas-store'

interface AgentSettingsDialogProps {
  onOpenChange(open: boolean): void
  open: boolean
}

const fullScreenDialogClassName = cn(
  'inset-0 left-0 top-0 h-dvh max-h-dvh w-screen max-w-none translate-x-0 translate-y-0',
  'grid grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-none bg-surface-container-lowest p-0 ring-0',
  'sm:max-w-none',
)

const settingsTabTriggerClassName = cn(
  'h-9 flex-none justify-start px-3 text-left text-caption',
  'data-[state=active]:text-foreground data-[state=active]:after:bg-foreground',
  'max-md:min-w-max md:w-full',
)

/**
 * In-chat agent configuration: this canvas's generation models, context
 * settings, and prompt packages without leaving the canvas. The models tab
 * edits the canvas's own layer; the account defaults it falls back to stay
 * on the account page, so one screen never offers two "default model"s.
 */
export function AgentSettingsDialog({ onOpenChange, open }: AgentSettingsDialogProps) {
  const m = useMessages()
  const workflowId = useCanvasStore((state) => state.hydratedWorkflowId)
  const canvasScope = useMemo(() => workflowId ? { id: workflowId, type: 'workflow' as const } : undefined, [workflowId])

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className={fullScreenDialogClassName} showCloseButton={false}>
        <header className="flex h-14 min-w-0 flex-none items-center justify-between gap-3 border-b border-border bg-surface-container-lowest px-4">
          <DialogHeader className="min-w-0 gap-0">
            <DialogTitle className="truncate text-base font-semibold">{m.workflow_canvas_agent_settings()}</DialogTitle>
          </DialogHeader>
          <DialogClose
            aria-label={m.workflow_canvas_agent_close()}
            className="inline-flex size-7 flex-none items-center justify-center rounded-md border border-transparent text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <X aria-hidden="true" className="size-4" />
          </DialogClose>
        </header>
        <Tabs className="min-h-0 gap-0 max-md:flex-col md:flex-row" defaultValue="generation" orientation="vertical">
          <TabsList
            className={cn(
              'h-auto w-full flex-none justify-start overflow-x-auto rounded-none border-b border-border bg-surface-container-lowest p-2',
              'max-md:flex-row md:h-full md:w-64 md:flex-col md:items-stretch md:overflow-x-hidden md:overflow-y-auto md:border-b-0 md:border-r',
            )}
            variant="line"
          >
            <TabsTrigger className={settingsTabTriggerClassName} value="generation">
              {m.agent_settings_tab_generation()}
            </TabsTrigger>
            <TabsTrigger className={settingsTabTriggerClassName} value="context">
              {m.agent_settings_tab_context()}
            </TabsTrigger>
            <TabsTrigger className={settingsTabTriggerClassName} value="prompts">
              {m.agent_settings_tab_prompts()}
            </TabsTrigger>
          </TabsList>
          <TabsContent className="min-h-0 overflow-y-auto bg-background px-4 py-5 md:px-8 md:py-6" value="generation">
            {canvasScope ? (
              <div className="mx-auto w-full max-w-3xl">
                <GenerationLayerEditor
                  description={m.generation_layer_canvas_description()}
                  scope={canvasScope}
                  title={m.generation_layer_canvas_title()}
                />
              </div>
            ) : (
              <div className="mx-auto w-full max-w-6xl">
                <GenerationProfileSection />
              </div>
            )}
          </TabsContent>
          <TabsContent className="min-h-0 overflow-y-auto bg-background px-4 py-5 md:px-8 md:py-6" value="context">
            <div className="mx-auto w-full max-w-6xl">
              <ContextSettingsSection />
            </div>
          </TabsContent>
          <TabsContent className="min-h-0 overflow-y-auto bg-background px-4 py-5 md:px-8 md:py-6" value="prompts">
            <div className="mx-auto w-full max-w-6xl">
              <PromptPackagesSection />
            </div>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
