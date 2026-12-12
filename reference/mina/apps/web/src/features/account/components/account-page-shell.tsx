import type { PropsWithChildren } from 'react'

import { cn } from '@mina/ui/lib/utils'

interface AccountPageShellProps extends PropsWithChildren {
  className?: string
  contentClassName?: string
  description?: string
  title: string
}

export function AccountPageShell({ children, className, contentClassName }: AccountPageShellProps) {
  return (
    <div className={cn('h-full min-h-0 min-w-0 overflow-y-auto bg-surface-container-lowest px-6 py-5 [scrollbar-gutter:stable] max-md:px-4 max-md:py-4', className)}>
      <div className={cn('grid w-full max-w-5xl content-start pb-10', contentClassName)}>
        {children}
      </div>
    </div>
  )
}
