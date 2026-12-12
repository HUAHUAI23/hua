import { useState } from 'react'
import { Loader2, WandSparkles } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Textarea } from '@mina/ui/components/textarea'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'

export function ShotRewriteDialog({ index, syncVideo = false, onClose, onSubmit }: {
  index: number
  syncVideo?: boolean
  onClose(): void
  onSubmit(instructions: string): Promise<unknown>
}) {
  const m = useMessages()
  const [instructions, setInstructions] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string>()

  return (
    <Dialog open onOpenChange={open => { if (!open && !submitting) onClose() }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" showCloseButton={!submitting}>
        <DialogHeader>
          <DialogTitle>{m.series_studio_shot_ai_rewrite_title({ index })}</DialogTitle>
          <DialogDescription>{syncVideo ? m.series_studio_shot_ai_rewrite_synced_hint() : m.series_studio_shot_ai_rewrite_hint()}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={async event => {
          event.preventDefault()
          if (!instructions.trim() || submitting) return
          setError(undefined)
          setSubmitting(true)
          try {
            await onSubmit(instructions.trim())
            onClose()
          } catch (error) {
            setError(getErrorMessage(error, m.series_studio_flow_action_failed()))
          } finally {
            setSubmitting(false)
          }
        }}>
          <label className="grid gap-2 text-xs font-medium">
            {m.series_studio_shot_ai_instructions()}
            <Textarea autoFocus required disabled={submitting} className="min-h-32 max-h-56 overflow-y-auto font-normal"
              onChange={event => setInstructions(event.target.value)} placeholder={m.series_studio_shot_ai_instructions_placeholder()} value={instructions} />
          </label>
          {error ? <p className="m-0 break-words text-xs text-destructive" role="alert">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button disabled={submitting} onClick={onClose} type="button" variant="outline">{m.series_studio_cancel()}</Button>
            <Button disabled={!instructions.trim() || submitting} type="submit">
              {submitting ? <Loader2 aria-hidden className="animate-spin" /> : <WandSparkles aria-hidden />}
              {m.series_studio_shot_ai_rewrite_submit()}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
