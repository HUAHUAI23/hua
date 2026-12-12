/** 渲染自由画布手动聚焦分区时的退出面包屑。 */
import { ArrowLeft, ChevronRight } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../app/i18n-provider'
import { exitCanvasSectionFocus } from '../react-flow/canvas-viewport-focus'
import { useCanvasStore } from '../store/canvas-store'
import { useCanvasUiStore } from '../store/canvas-ui-store'

export function CanvasFocusBreadcrumb() {
  const m = useMessages()
  const focused = useCanvasUiStore((state) => state.focusedSectionNodeId)
  // A pinned isolation is the surface itself — the host already names it
  // and there is nowhere to go back to, so the breadcrumb stays away.
  const pinned = useCanvasUiStore((state) => state.sectionFocusPinned)
  const title = useCanvasStore((state) => state.nodes.find((node) => node.id === focused)?.data.title)
  if (!focused || pinned) return null
  return (
    <div
      className="nodrag nowheel nopan pointer-events-auto absolute left-3 top-14 z-20 flex h-9 max-w-[min(26rem,calc(100%_-_1.5rem))] items-center gap-1 rounded-md border border-border bg-background px-1.5 text-xs shadow-floating"
      data-mina-canvas-ignore="true"
    >
      <Button
        aria-label={m.workflow_canvas_exit_section()}
        className="flex-none text-muted-foreground"
        onClick={exitCanvasSectionFocus}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <ArrowLeft aria-hidden="true" />
      </Button>
      <span aria-hidden="true" className="mx-0.5 h-4 w-px flex-none bg-border" />
      <span className="min-w-0 truncate px-1 text-muted-foreground">{m.workflow_canvas_focus_root()}</span>
      <ChevronRight aria-hidden="true" className="size-3.5 flex-none text-foreground-quaternary" />
      <span className="min-w-0 truncate pr-1 font-medium text-foreground">{title ?? m.workflow_canvas_focus_section()}</span>
    </div>
  )
}
