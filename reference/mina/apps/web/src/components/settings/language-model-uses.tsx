/**
 * Which language model each workspace uses. The canvas and production studio's assistant reads the
 * images on the canvas; the script workbench only works with text, so it may use a model that
 * writes better or costs less. Each form brings its own controls: typed, picked from a relay's
 * list, or from the platform's catalogue.
 */
import type { ReactNode } from 'react'

import { useMessages } from '../../app/i18n-provider'
import { ConnectionField } from './connection-fields'

export function LanguageModelUses({ canvas, canvasHint, canvasWarning, script, scriptHint, footer }: {
  canvas: ReactNode
  canvasHint: string
  /** Said when the canvas's model reads text only: its assistant then cannot look at images. */
  canvasWarning?: string | undefined
  script: ReactNode
  scriptHint: string
  /** Shown once under both, such as where their options come from. */
  footer?: ReactNode
}) {
  const m = useMessages()
  return <section className="grid gap-3">
    <div className="grid gap-1">
      <h3 className="m-0 text-sm font-medium">{m.llm_uses_title()}</h3>
      <p className="m-0 max-w-2xl text-xs leading-5 text-muted-foreground">{m.llm_uses_hint()}</p>
    </div>
    <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
      <ConnectionField label={m.llm_use_canvas()} hint={canvasHint}>
        {canvas}
        {canvasWarning ? <p role="status" className="m-0 text-xs leading-5 font-normal text-warning">{canvasWarning}</p> : null}
      </ConnectionField>
      <ConnectionField label={m.llm_use_script()} hint={scriptHint}>{script}</ConnectionField>
    </div>
    {footer}
  </section>
}
