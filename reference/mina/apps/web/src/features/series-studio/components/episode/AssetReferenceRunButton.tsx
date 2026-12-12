import { useRef, useState } from 'react'
import { Check, Loader2, Play } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { useMessages } from '../../../../app/i18n-provider'

/** A section run resumes missing work and reuses unchanged outputs. Individual remakes
 * remain explicit actions on the selected asset/image. */
export function AssetReferenceRunButton({ count, disabled, hasRun, onRun, primary, running, ready = false }: {
  count: number
  disabled: boolean
  hasRun: boolean
  onRun(): void | Promise<void>
  primary: boolean
  running: boolean
  /** All episode states already have a current reference image. */
  ready?: boolean
}) {
  const m = useMessages()
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const working = submitting || running
  const blocked = disabled || working || count === 0 || ready
  const run = async () => {
    if (blocked || submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    try { await onRun() }
    finally { submittingRef.current = false; setSubmitting(false) }
  }
  return <HoverTooltip disabled={!hasRun && !ready} label={ready ? m.series_studio_assets_references_ready_hint() : m.series_studio_assets_regenerate_hint()} side="bottom">
    <Button aria-busy={working} disabled={blocked} onClick={() => void run()} size="sm" variant={primary ? 'default' : 'outline'}>
      {working ? <Loader2 aria-hidden className="animate-spin" /> : ready ? <Check aria-hidden /> : <Play aria-hidden />}
      {working ? m.series_studio_assets_generating_images()
        : ready ? m.series_studio_assets_references_ready()
        : hasRun ? m.series_studio_assets_regenerate_images() : m.series_studio_assets_run_images({ count })}
    </Button>
  </HoverTooltip>
}
