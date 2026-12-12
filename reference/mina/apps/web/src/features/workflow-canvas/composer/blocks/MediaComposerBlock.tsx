import type { ComposerRuntime, ComposerSurface } from '../types'
import type { MediaGenerationCanvasNode } from '../../domain/canvas-node-types'
import { MediaComposerShell } from './MediaComposerShell'
import { useMessages } from '../../../../app/i18n-provider'

interface MediaComposerBlockProps {
  node: MediaGenerationCanvasNode
  runtime: ComposerRuntime
  surface: Exclude<ComposerSurface, 'hidden'>
}

export function MediaComposerBlock({ node, runtime }: MediaComposerBlockProps) {
  const m = useMessages()
  return (
    <MediaComposerShell
      mode="expanded"
      runError={runtime.runError}
      running={runtime.runningNodeIds?.includes(node.id) ?? runtime.runningNodeId === node.id}
      submitLabel={m.workflow_canvas_run_to_node()}
    />
  )
}
