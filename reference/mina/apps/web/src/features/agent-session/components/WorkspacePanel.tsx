import { MoreHorizontal, X } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { messageByKey } from '../../agent-plaza/domain/agent-copy'
import { workspaceMenu, workspacePanel } from '../domain/panel-registry'
import { useSessionController } from './session-context'

/**
 * The workspace beside the conversation (docs/design/agent-plaza/05 §3.5): one tab per artifact,
 * each rendered by the panel its capability pack registered. Every panel is a live view of the
 * workspace as it is now, not of a moment in the conversation. No rules divide it: the tabs, the
 * panel and the pack's overflow menu sit on one surface, set apart from the conversation by tone.
 */
export function WorkspacePanel({ className }: { className?: string }) {
  const m = useMessages()
  const c = useSessionController()
  const artifacts = (c.session?.artifacts ?? []).filter(artifact =>
    workspacePanel(artifact.panel) &&
    (artifact.kind !== 'edit' || c.session?.settings?.editing === 'advanced')
  )
  const active = artifacts.find(artifact => artifact.panel === c.panel) ?? artifacts[0]
  if (!c.session || !active) return null
  const Panel = workspacePanel(active.panel)!
  const Menu = workspaceMenu(active.pack)
  return <aside aria-label={m.agent_workspace_label()} className={cn('flex min-h-0 min-w-0 flex-col bg-sidebar', className)}>
    <div className="flex h-12 flex-none items-center gap-1 px-3">
      <div role="tablist" aria-label={m.agent_workspace_label()} className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        {artifacts.map(artifact => <button key={artifact.panel} type="button" role="tab" aria-selected={artifact.panel === active.panel} onClick={() => c.openPanel(artifact.panel)}
          className={cn('inline-flex h-7 flex-none items-center gap-1.5 rounded-full px-3 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
            artifact.panel === active.panel ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground', !artifact.exists && 'text-foreground-quaternary')}>
          {messageByKey(m, artifact.titleMessageKey)}
          {artifact.count ? <span className="text-xs text-muted-foreground tabular-nums">{artifact.count}</span> : null}
          {artifact.attention ? <span role="img" aria-label={m.agent_workspace_attention()} title={m.agent_workspace_attention()} className="size-1.5 rounded-full bg-destructive" /> : null}
        </button>)}
      </div>
      {Menu ? <DropdownMenu>
        <HoverTooltip label={m.agent_workspace_more()}>
          <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={m.agent_workspace_more()} className="flex-none text-muted-foreground"><MoreHorizontal /></Button></DropdownMenuTrigger>
        </HoverTooltip>
        <DropdownMenuContent align="end"><Menu session={c.session} /></DropdownMenuContent>
      </DropdownMenu> : null}
      <HoverTooltip label={m.agent_workspace_close()}>
        <Button size="icon-sm" variant="ghost" aria-label={m.agent_workspace_close()} className="flex-none text-muted-foreground" onClick={() => c.openPanel(undefined)}><X /></Button>
      </HoverTooltip>
    </div>
    <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto">
      <Panel session={c.session} artifact={active} onReviewEditing={c.setEditingGate} onConfirmBrief={item => c.update({ confirmBrief: [item] })} onPoint={c.point} onAsk={c.ask} onEstimate={c.estimate} onAct={c.act} />
    </div>
  </aside>
}
