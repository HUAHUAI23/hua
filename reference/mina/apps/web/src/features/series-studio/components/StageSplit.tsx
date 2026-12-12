import type { ReactNode } from 'react'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  useDefaultLayout,
} from '@mina/ui/components/resizable'

interface StageSplitProps {
  /** The stage itself: canvas, document, table. Always present. */
  children: ReactNode
  /** What sits on the right, when anything does. */
  aside?: ReactNode
  /** What sits on the left, when anything does: a library, a rail. */
  lead?: ReactNode
  leadDefaultSize?: string
  asideDefaultSize?: string
  asideMaxSize?: string
  asideMinSize?: string
  /** Persists this split's own layout; unique per surface. */
  id: string
  /**
   * What is behind the split. The gutter and the panel margins take
   * this colour so the seam reads as part of the stage rather than as a
   * white strip cutting across it.
   */
  tone?: 'canvas' | 'surface'
}

// The gutter shows no rule of its own; a grip appears under the cursor,
// the same way the canvas route's does — the panels already read as two
// surfaces without a line between them.
const handleClassName = 'z-40 w-3 [&>div]:h-9 [&>div]:w-1 [&>div]:rounded-full [&>div]:bg-border/70 [&>div]:transition-colors hover:[&>div]:bg-foreground-quaternary focus-visible:[&>div]:bg-foreground-quaternary active:[&>div]:bg-foreground-secondary'
const toneClassName = {
  canvas: 'bg-canvas-background',
  surface: 'bg-background',
} as const

/**
 * A stage and whatever it works beside — the conversation, a document,
 * a form. One resizable split, so every surface in the workbench drags
 * from the same visible grip and nothing has to float over anything
 * else to stay reachable.
 */
export function StageSplit({
  aside,
  asideDefaultSize = '32%',
  asideMaxSize = '52%',
  asideMinSize = '24%',
  children,
  id,
  lead,
  leadDefaultSize = '22%',
  tone = 'surface',
}: StageSplitProps) {
  const layout = useDefaultLayout({
    id,
    panelIds: [
      ...(lead ? ['lead'] : []),
      'stage',
      ...(aside ? ['aside'] : []),
    ],
  })
  const stageSize = 100 -
    (aside ? Number.parseFloat(asideDefaultSize) : 0) -
    (lead ? Number.parseFloat(leadDefaultSize) : 0)

  return (
    <ResizablePanelGroup
      className="h-full w-full"
      {...(layout.defaultLayout ? { defaultLayout: layout.defaultLayout } : {})}
      id={id}
      onLayoutChanged={layout.onLayoutChanged}
      orientation="horizontal"
    >
      {lead ? (
        <>
          <ResizablePanel
            className={`min-w-0 overflow-hidden py-3 pl-3 ${toneClassName[tone]}`}
            defaultSize={leadDefaultSize}
            id="lead"
            maxSize="40%"
            minSize="16%"
          >
            {lead}
          </ResizablePanel>
          <ResizableHandle className={`${handleClassName} ${toneClassName[tone]}`} withHandle />
        </>
      ) : null}
      <ResizablePanel
        className="relative min-w-0"
        defaultSize={`${stageSize}%`}
        id="stage"
        minSize={aside || lead ? '30%' : '100%'}
      >
        {children}
      </ResizablePanel>
      {aside ? (
        <>
          <ResizableHandle className={`${handleClassName} ${toneClassName[tone]}`} withHandle />
          {/* The panel keeps a margin of the stage's own colour, so it
              reads as something set on the stage rather than a wall
              bolted to its edge. */}
          <ResizablePanel
            className={`min-w-0 overflow-hidden py-3 pr-3 ${toneClassName[tone]}`}
            defaultSize={asideDefaultSize}
            id="aside"
            maxSize={asideMaxSize}
            minSize={asideMinSize}
          >
            {aside}
          </ResizablePanel>
        </>
      ) : null}
    </ResizablePanelGroup>
  )
}
