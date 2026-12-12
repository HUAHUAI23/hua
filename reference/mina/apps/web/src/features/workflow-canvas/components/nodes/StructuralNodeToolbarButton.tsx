import type { LucideIcon } from 'lucide-react'

import { HoverTooltip } from '@mina/ui/components/hover-tooltip'

interface StructuralNodeToolbarButtonProps {
  disabled?: boolean | undefined
  icon: LucideIcon
  label: string
  onClick(): void
  showLabel?: boolean | undefined
}

const iconOnlyButtonClassName = 'nodrag nopan nowheel flex size-7 items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:text-foreground-quaternary'
const labeledButtonClassName = 'nodrag nopan nowheel flex h-7 max-w-44 items-center gap-1.5 rounded-md border-0 bg-transparent px-3 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:text-foreground-quaternary'

export function StructuralNodeToolbarButton({
  disabled,
  icon: Icon,
  label,
  onClick,
  showLabel,
}: StructuralNodeToolbarButtonProps) {
  return (
    <HoverTooltip disabled={Boolean(showLabel)} label={label} side="top" sideOffset={8}>
      <button
        aria-label={label}
        className={showLabel ? labeledButtonClassName : iconOnlyButtonClassName}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation()
          onClick()
        }}
        onPointerDown={(event) => event.stopPropagation()}
        type="button"
      >
        <Icon aria-hidden="true" size={15} />
        {showLabel ? <span className="truncate">{label}</span> : null}
      </button>
    </HoverTooltip>
  )
}
