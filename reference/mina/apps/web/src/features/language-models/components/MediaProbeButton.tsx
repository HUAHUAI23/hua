import { useState } from 'react'
import type { MediaProbeResult } from '@mina/contracts/modules/language-models'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { probeLanguageModel } from '../api/language-models.client'

/**
 * Tests whether a model really reads video or transcribes audio on the routes it would use: a relay
 * may accept such a request and pass on only its text. Shows what the test found next to the button.
 */
export function MediaProbeButton({ model, kind, className }: { model: string; kind: 'video' | 'audio'; className?: string }) {
  const m = useMessages()
  const [state, setState] = useState<{ model: string; result?: MediaProbeResult; error?: string; running: boolean }>({ model, running: false })
  const current = state.model === model ? state : { model, running: false }
  const run = async () => {
    setState({ model, running: true })
    try {
      const response = await probeLanguageModel({ model, kind })
      setState({ model, running: false, result: response.result })
    } catch (error) {
      setState({ model, running: false, error: getErrorMessage(error, m.model_probe_unknown()) })
    }
  }
  const label = current.error ?? (current.result === 'supported' ? (kind === 'video' ? m.model_probe_video_supported() : m.model_probe_audio_supported())
    : current.result === 'dropped' ? m.model_probe_dropped() : current.result === 'refused' ? m.model_probe_refused() : current.result === 'unknown' ? m.model_probe_unknown() : undefined)
  return <span className={cn('flex min-w-0 items-center gap-2', className)}>
    <HoverTooltip label={m.model_probe_hint()}>
      <Button type="button" size="xs" variant="ghost" disabled={current.running} onClick={() => void run()}>
        {current.running ? <Spinner className="size-3" /> : null}{current.running ? m.model_probe_running() : m.model_probe_run()}
      </Button>
    </HoverTooltip>
    {label ? <span role="status" data-testid={`model-probe-${kind}`} className={cn('min-w-0 truncate text-xs', current.result === 'supported' ? 'text-success' : 'text-warning')}>{label}</span> : null}
  </span>
}
