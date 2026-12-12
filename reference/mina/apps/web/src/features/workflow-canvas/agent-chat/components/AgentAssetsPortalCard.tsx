/** Positions the workflow resource manager beside chat without covering the canvas. */
import type { CSSProperties } from 'react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, X } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { StyleProfilePanel } from '../../../agent-settings/components/StyleProfilePanel'
import { StoryAssetsBoard } from '../../../story-assets/components/story-assets-board'
import { useCanvasAssetScope } from '../../assets/use-canvas-asset-scope'

interface AgentAssetsPortalCardProps {
  anchorElement: HTMLElement | null
  onOpenChange(open: boolean): void
  open: boolean
  workflowId: string
}

const viewportMargin = 12
const chatGap = 12
const cardMaxWidth = 640
const cardMinWidth = 360
const cardMinHeight = 360
const resourceTabs = ['story-assets', 'style'] as const
type ResourceTab = typeof resourceTabs[number]

const resourceTabTriggerClassName = cn(
  'h-10 flex-1 rounded-none border-0 bg-transparent px-3 text-caption font-semibold text-foreground-secondary shadow-none',
  'hover:bg-transparent hover:text-foreground data-active:bg-transparent',
  'group-data-[orientation=horizontal]/tabs:after:bottom-0',
)

const computeCardPosition = (anchorElement: HTMLElement): CSSProperties => {
  const rect = anchorElement.getBoundingClientRect()
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const availableLeft = rect.left - chatGap - viewportMargin
  const width = Math.min(
    cardMaxWidth,
    viewportWidth - viewportMargin * 2,
    Math.max(cardMinWidth, availableLeft),
  )
  const maxHeight = Math.max(
    cardMinHeight,
    Math.min(viewportHeight - viewportMargin * 2, rect.height - viewportMargin * 2),
  )
  const left = Math.max(
    viewportMargin,
    Math.min(rect.left - chatGap - width, viewportWidth - width - viewportMargin),
  )
  const top = Math.max(
    viewportMargin,
    Math.min(rect.top + viewportMargin, viewportHeight - maxHeight - viewportMargin),
  )

  return {
    left,
    maxHeight,
    top,
    width,
  }
}

export function AgentAssetsPortalCard({
  anchorElement,
  onOpenChange,
  open,
  workflowId,
}: AgentAssetsPortalCardProps) {
  const m = useMessages()
  const scopeQuery = useCanvasAssetScope(workflowId, open)
  const scope = scopeQuery.data
  const [position, setPosition] = useState<CSSProperties | undefined>(undefined)
  const [resourceTab, setResourceTab] = useState<ResourceTab>('story-assets')

  useEffect(() => {
    if (!open || !anchorElement) {
      return
    }

    let frameId: number | undefined
    const updatePosition = () => {
      frameId = undefined
      setPosition(computeCardPosition(anchorElement))
    }
    const schedulePositionUpdate = () => {
      if (frameId !== undefined) {
        return
      }
      frameId = window.requestAnimationFrame(updatePosition)
    }

    schedulePositionUpdate()

    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? undefined
      : new ResizeObserver(schedulePositionUpdate)
    resizeObserver?.observe(anchorElement)
    resizeObserver?.observe(document.documentElement)
    window.addEventListener('resize', schedulePositionUpdate)
    window.addEventListener('scroll', schedulePositionUpdate, true)

    return () => {
      if (frameId !== undefined) {
        window.cancelAnimationFrame(frameId)
      }
      resizeObserver?.disconnect()
      window.removeEventListener('resize', schedulePositionUpdate)
      window.removeEventListener('scroll', schedulePositionUpdate, true)
    }
  }, [anchorElement, open])

  useEffect(() => {
    if (!open) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onOpenChange(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onOpenChange, open])

  const portalRoot = typeof document === 'undefined' ? null : document.body
  if (!open || !anchorElement || !portalRoot || !position) {
    return null
  }

  return createPortal(
    <Tabs
      className="nodrag nowheel nopan pointer-events-auto fixed z-[46] grid grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-floating"
      aria-label={m.workflow_canvas_agent_resources()}
      data-mina-canvas-ignore="true"
      onValueChange={(value) => {
        if ((resourceTabs as readonly string[]).includes(value)) {
          setResourceTab(value as ResourceTab)
        }
      }}
      role="dialog"
      style={position}
      value={resourceTab}
    >
      <header className="relative flex min-h-11 min-w-0 items-center border-b border-border/80 bg-surface-container-lowest px-3">
        {scope ? (
          <TabsList className="min-w-0 flex-1 justify-start gap-0 rounded-none bg-transparent p-0 pr-9 group-data-[orientation=horizontal]/tabs:h-10" variant="line">
            <TabsTrigger className={resourceTabTriggerClassName} value="story-assets">
              {m.agent_resources_tab_story_assets()}
            </TabsTrigger>
            <TabsTrigger className={resourceTabTriggerClassName} value="style">
              {m.agent_resources_tab_style()}
            </TabsTrigger>
          </TabsList>
        ) : null}
        <Button
          aria-label={m.workflow_canvas_agent_close()}
          className="absolute right-2 top-1/2 size-7 -translate-y-1/2 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => onOpenChange(false)}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <X aria-hidden className="size-4" />
        </Button>
      </header>
      <div className="min-h-0 overflow-y-auto overscroll-contain bg-surface-container-low">
        {scope ? (
          <>
            <TabsContent className="min-h-full bg-surface-container-lowest p-3" value="story-assets">
              <StoryAssetsBoard scope={scope} surface="panel" />
            </TabsContent>
            <TabsContent className="min-h-full px-3 py-3" value="style">
              <StyleProfilePanel compact scope={scope} />
            </TabsContent>
          </>
        ) : (
          <p className="flex items-center gap-2 px-3 py-3 text-sm text-foreground-secondary" role="status">
            <Loader2 aria-hidden className="size-4 animate-spin" />
            {m.agent_resources_loading()}
          </p>
        )}
      </div>
    </Tabs>,
    portalRoot,
  )
}
