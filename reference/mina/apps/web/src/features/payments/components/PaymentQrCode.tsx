import { useMemo, type ReactNode } from 'react'
import { encode } from 'uqr'

import { cn } from '@mina/ui/lib/utils'

/**
 * A payment code drawn as one SVG path. It stays dark on white in both themes (`qr-*` tokens):
 * some scanners refuse an inverted code. `overlay` covers it when the code can no longer be paid.
 */
export function PaymentQrCode({ value, label, overlay, className }: { value: string; label: string; overlay?: ReactNode; className?: string }) {
  const { path, size } = useMemo(() => {
    const { data, size } = encode(value, { ecc: 'M', border: 0 })
    let path = ''
    data.forEach((row, y) => row.forEach((dark, x) => { if (dark) path += `M${x} ${y}h1v1h-1z` }))
    return { path, size }
  }, [value])
  return <div className={cn('relative grid size-48 place-items-center rounded-md border border-border bg-qr-surface p-3', className)}>
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className={cn('size-full text-qr-ink', overlay ? 'opacity-10' : undefined)}>
      <path d={path} fill="currentColor" />
    </svg>
    {overlay ? <div className="absolute inset-0 grid place-items-center rounded-md p-4 text-center">{overlay}</div> : null}
  </div>
}
