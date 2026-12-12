import { forwardRef, type ComponentProps } from 'react'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

const headerIconButtonClassName =
  'size-7 data-[state=open]:bg-accent'

/** Ghost icon button used across the agent chat header so every control shares one look. */
export const AgentChatHeaderButton = forwardRef<HTMLButtonElement, ComponentProps<typeof Button>>(
  function AgentChatHeaderButton({ className, ...props }, ref) {
    return (
      <Button
        ref={ref}
        className={cn(headerIconButtonClassName, className)}
        size="icon-sm"
        type="button"
        variant="ghost"
        {...props}
      />
    )
  },
)
