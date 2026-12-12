import { ChevronDown, MousePointer2, Workflow } from 'lucide-react'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@mina/ui/components/dropdown-menu'
import { useMessages } from '../../../../app/i18n-provider'

export function GroupRunModeMenu({ isFlowGroup, assetGroup = false, disabledReason, onChange }: {
  isFlowGroup: boolean
  assetGroup?: boolean
  disabledReason: string | undefined
  onChange(type: 'flow_group' | 'node_group'): void
}) {
  const m = useMessages()
  const label = isFlowGroup ? m.workflow_canvas_group_mode_flow() : m.workflow_canvas_group_mode_manual()
  const Icon = isFlowGroup ? Workflow : MousePointer2
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={m.workflow_canvas_group_mode_label({ mode: label })}
          className="nodrag nopan nowheel flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          onPointerDown={event => event.stopPropagation()}
          type="button"
        >
          <Icon aria-hidden size={15} />{label}<ChevronDown aria-hidden size={13} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="nodrag nopan nowheel w-80 max-w-[calc(100vw-24px)]" data-mina-canvas-ignore="true" side="top" sideOffset={10}>
        <DropdownMenuLabel>{m.workflow_canvas_group_mode_title()}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          onValueChange={value => {
            if (!disabledReason && (value === 'flow_group' || value === 'node_group') && value !== (isFlowGroup ? 'flow_group' : 'node_group')) onChange(value)
          }}
          value={isFlowGroup ? 'flow_group' : 'node_group'}
        >
          <DropdownMenuRadioItem className="items-start gap-2 py-3" disabled={!isFlowGroup && Boolean(disabledReason)} value="flow_group">
            <Workflow aria-hidden className="mt-0.5" />
            <span><span className="block font-medium">{m.workflow_canvas_group_mode_flow()}</span>
              <span className="mt-1 block text-xs leading-5 text-muted-foreground">{assetGroup ? m.series_studio_assets_reference_details_hint() : m.workflow_canvas_group_mode_flow_description()}</span>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem className="items-start gap-2 py-3" disabled={isFlowGroup && Boolean(disabledReason)} value="node_group">
            <MousePointer2 aria-hidden className="mt-0.5" />
            <span><span className="block font-medium">{m.workflow_canvas_group_mode_manual()}</span>
              <span className="mt-1 block text-xs leading-5 text-muted-foreground">{m.workflow_canvas_group_mode_manual_description()}</span>
            </span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {disabledReason ? <><DropdownMenuSeparator /><p className="m-0 px-2 py-2 text-xs leading-5 text-muted-foreground">{disabledReason}</p></> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
