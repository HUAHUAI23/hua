/** The line under the assistant header that says what the conversation is working on. */
import { ChevronDown, Clapperboard, FileText, Image, LayoutDashboard, Group, Pin, PinOff, SquarePen, Type, Upload } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@mina/ui/components/dropdown-menu'
import type { WorkflowNodeType } from '@mina/contracts/modules/canvas'

import { useMessages } from '../../../app/i18n-provider'
import { AgentChatHeaderButton } from '../agent-chat/components/AgentChatHeaderButton'
import { useCanvasStore } from '../store/canvas-store'
import type { CanvasAssistantTarget } from './target'

const nodeIcons: Record<WorkflowNodeType, LucideIcon> = {
  document_ref: FileText,
  flow_group: Group,
  image_generation: Image,
  local_upload: Upload,
  node_group: Group,
  text: Type,
  video_generation: Clapperboard,
}

interface AssistantScopeBarProps {
  target: CanvasAssistantTarget
  pinned: boolean
  onPin(target: CanvasAssistantTarget | undefined): void
}

export function AssistantScopeBar({ target, pinned, onPin }: AssistantScopeBarProps) {
  const m = useMessages()
  const nodes = useCanvasStore(state => state.nodes)
  const nodeById = (id: string) => nodes.find(node => node.id === id)
  const node = target.kind === 'node' ? nodeById(target.nodeId) : undefined
  const NodeIcon = node ? nodeIcons[node.data.nodeType] : undefined
  const pinLabel = pinned ? m.canvas_assistant_unpin() : m.canvas_assistant_pin()
  return (
    <div
      aria-label={m.canvas_assistant_scope()}
      className="flex h-9 min-w-0 items-center gap-1 border-y border-border bg-muted/40 px-3 text-xs text-muted-foreground"
      role="group"
    >
      <LayoutDashboard aria-hidden="true" className="size-3.5 flex-none" />
      <span className={target.kind === 'canvas' ? 'font-medium text-foreground' : undefined}>{m.canvas_assistant_scope_canvas()}</span>
      {target.kind !== 'canvas' ? <span aria-hidden="true" className="text-foreground-quaternary">/</span> : null}
      {target.kind === 'node' ? (
        <span className="flex min-w-0 items-center gap-1 font-medium text-foreground">
          {NodeIcon ? <NodeIcon aria-hidden="true" className="size-3.5 flex-none" /> : null}
          <span className="truncate">{node?.data.title}</span>
        </span>
      ) : null}
      {target.kind === 'draft' ? (
        <span className="flex min-w-0 items-center gap-1 font-medium text-foreground">
          <SquarePen aria-hidden="true" className="size-3.5 flex-none" />
          <span className="truncate">{m.canvas_assistant_scope_draft()}</span>
        </span>
      ) : null}
      {target.kind === 'selection' ? (
        <DropdownMenu>
          <DropdownMenuTrigger className="flex min-w-0 items-center gap-1 rounded-sm px-1 font-medium text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
            <span className="truncate">{m.canvas_assistant_scope_selection({ count: target.nodeIds.length })}</span>
            <ChevronDown aria-hidden="true" className="size-3 flex-none" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-72 w-56 overflow-y-auto">
            {target.nodeIds.map(id => {
              const entry = nodeById(id)
              const Icon = entry ? nodeIcons[entry.data.nodeType] : undefined
              return (
                <DropdownMenuItem key={id} onSelect={() => onPin({ kind: 'node', nodeId: id })}>
                  {Icon ? <Icon aria-hidden="true" /> : null}
                  <span className="truncate">{entry?.data.title ?? id}</span>
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <span className="flex-1" />
      {/* Pinning the canvas too: the person can look around the nodes and stay in the canvas conversation. */}
      {(
        <HoverTooltip label={pinLabel} side="bottom">
          <AgentChatHeaderButton
            aria-label={pinLabel}
            aria-pressed={pinned}
            className="size-6 [&_svg]:size-3.5"
            onClick={() => onPin(pinned ? undefined : target)}
          >
            {pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
          </AgentChatHeaderButton>
        </HoverTooltip>
      )}
    </div>
  )
}
