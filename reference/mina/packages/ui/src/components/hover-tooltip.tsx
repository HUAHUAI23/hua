"use client"

import * as React from "react"

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "#components/tooltip"
import { cn } from "#lib/utils"

interface HoverTooltipProps extends Omit<React.ComponentPropsWithoutRef<"span">, "children" | "content"> {
  children: React.ReactNode
  contentClassName?: string | undefined
  disabled?: boolean | undefined
  label: React.ReactNode
  /** Kept for existing callers. Tooltips always escape clipping containers. */
  portal?: boolean | undefined
  side?: "top" | "right" | "bottom" | "left" | undefined
  sideOffset?: number | undefined
}

function HoverTooltip({
  children, className, contentClassName, disabled, label, portal: _portal,
  side = "top", sideOffset = 8, ...props
}: HoverTooltipProps) {
  const [open, setOpen] = React.useState(false)
  React.useEffect(() => { if (disabled) setOpen(false) }, [disabled])
  return (
    <TooltipProvider>
      <Tooltip open={!disabled && open} onOpenChange={next => setOpen(!disabled && next)}>
        <TooltipTrigger asChild>
          <span className={cn("relative inline-flex w-fit", className)} data-slot="hover-tooltip" {...props}>
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent
          className={cn("z-[1001] max-w-[min(20rem,calc(100vw-16px))] whitespace-normal break-words", contentClassName)}
          side={side}
          sideOffset={sideOffset}
          collisionPadding={8}
        >
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export { HoverTooltip }
