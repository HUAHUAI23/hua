import { lazy, Suspense } from 'react'
import { Loader2 } from 'lucide-react'
import type { ScriptEditorProps } from '@mina/editor'

const LazyScriptEditor = lazy(() => import('@mina/editor').then((module) => ({ default: module.ScriptEditor })))

/** Load the rich-text runtime only when a document panel is opened. */
export function ScriptEditor(props: ScriptEditorProps) {
  return (
    <Suspense fallback={(
      <div aria-busy="true" aria-label={props.ariaLabel} className="grid h-full min-h-32 place-items-center text-muted-foreground" role="status">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
      </div>
    )}>
      <LazyScriptEditor {...props} />
    </Suspense>
  )
}
