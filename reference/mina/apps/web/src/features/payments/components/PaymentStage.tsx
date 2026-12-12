import type { ReactNode } from 'react'
import { CircleAlert, Loader2, ScanLine } from 'lucide-react'

import { cn } from '@mina/ui/lib/utils'

import { PaymentQrCode } from './PaymentQrCode'

/**
 * What is being paid for, as one quiet row above the code: the item on the left, the amount the
 * reader is about to pay on the right — the number they check against their phone.
 */
export function PaymentSummary({ amount, detail, listAmount, title }: { amount: string; detail?: string | undefined; listAmount?: string | undefined; title: string }) {
  return <div className="flex items-center justify-between gap-4 rounded-md bg-muted px-4 py-3">
    <span className="grid min-w-0 gap-0.5">
      <span className="truncate text-sm font-medium text-foreground">{title}</span>
      {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
    </span>
    <span className="flex shrink-0 items-baseline gap-1.5 tabular-nums">
      {listAmount ? <span className="text-xs text-muted-foreground line-through">{listAmount}</span> : null}
      <span className="text-xl font-semibold text-foreground">{amount}</span>
    </span>
  </div>
}

type PaymentCodeState =
  | { kind: 'preparing'; label: string }
  | { kind: 'ready'; value: string; label: string }
  | { kind: 'closed'; value: string; label: string; action?: ReactNode }
  | { kind: 'problem'; title: string; message: string; action?: ReactNode }

/**
 * The payment code and the line under it. Every state — preparing, ready, expired, a provider that
 * refused the order — keeps the code's footprint, so the dialog never jumps while it settles.
 */
export function PaymentCode({ caption, footnote, state }: { caption?: ReactNode; footnote?: ReactNode; state: PaymentCodeState }) {
  return <div className="grid justify-items-center gap-3 py-1">
    {state.kind === 'ready' ? <PaymentQrCode value={state.value} label={state.label} /> : null}
    {state.kind === 'closed' ? <PaymentQrCode value={state.value} label={state.label} overlay={<div className="grid justify-items-center gap-2">
      <span className="text-sm font-medium text-foreground">{state.label}</span>{state.action}
    </div>} /> : null}
    {state.kind === 'preparing' ? <Frame>
      <span role="status" aria-busy="true" className="grid justify-items-center gap-2 text-xs text-muted-foreground"><Loader2 aria-hidden="true" className="size-4 animate-spin" />{state.label}</span>
    </Frame> : null}
    {state.kind === 'problem' ? <Frame className="h-auto min-h-48 w-full max-w-xs py-5">
      <span role="alert" className="grid justify-items-center gap-2 px-2 text-center">
        <CircleAlert aria-hidden="true" className="size-5 text-muted-foreground" />
        <span className="text-sm font-medium text-foreground">{state.title}</span>
        <span className="text-xs leading-5 text-muted-foreground">{state.message}</span>
        {state.action ? <span className="pt-1">{state.action}</span> : null}
      </span>
    </Frame> : null}
    {caption ? <p aria-live="polite" className="m-0 flex items-center gap-2 text-sm text-foreground"><ScanLine aria-hidden="true" className="size-4 text-muted-foreground" />{caption}</p> : null}
    {footnote ? <p className="m-0 -mt-1.5 text-xs text-muted-foreground tabular-nums">{footnote}</p> : null}
  </div>
}

function Frame({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid size-48 place-items-center rounded-md border border-border bg-background', className)}>{children}</div>
}
