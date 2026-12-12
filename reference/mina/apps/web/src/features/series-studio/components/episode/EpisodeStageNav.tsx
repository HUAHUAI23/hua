import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowLeft, ChevronLeft, ChevronRight, CloudCheck, CloudOff, CloudUpload, Frame, UserRoundPlus } from 'lucide-react'
import type { EpisodeWithFacts } from '@mina/contracts/modules/series/episode'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { cn } from '@mina/ui/lib/utils'

import { agentReturnSession } from '../../../../app/agent-return'
import { useMessages } from '../../../../app/i18n-provider'
import { ShareDialog } from '../../../collaboration/components/ShareDialog'
import { useCanvasStore } from '../../../workflow-canvas/store/canvas-store'
import { EPISODE_STAGES, episodeStageStates, type EpisodeStage } from '../../domain/episode-stage'

interface EpisodeStageNavProps {
  activeStage: EpisodeStage
  assetsConfirmed: boolean
  storyboardConfirmed: boolean
  episode: EpisodeWithFacts
  neighbors: { next?: EpisodeWithFacts | undefined; previous?: EpisodeWithFacts | undefined }
  onSelectStage(stage: EpisodeStage): void
  projectId: string
}

const navClassName = 'pointer-events-auto grid min-h-10 max-w-full items-center gap-x-2 gap-y-1 rounded-lg border border-border bg-surface-container-lowest/95 px-1.5 py-1 text-foreground shadow-floating backdrop-blur-sm'
const dividerClassName = 'mx-1 h-5 w-px flex-none bg-border'
const titleClassName = 'min-w-0 max-w-56 truncate px-1 text-sm font-semibold'
const linkClassName = 'flex size-7 flex-none items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
const doneDotClassName = 'size-1.5 flex-none rounded-full bg-success'
const activeDotClassName = 'size-1.5 flex-none rounded-full bg-foreground-quaternary'

const tabClassName = (active: boolean): string =>
  active
    ? 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-2 py-1 text-sm font-medium text-foreground'
    : 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground'

/**
 * Breakdown titles often already read "第 1 集" / "Episode 1"; showing
 * the ordinal again reads as a bug, so the label is only prefixed when
 * the title does not already carry it.
 */
export const episodeHeading = (
  m: { series_studio_episode_label(params: { number: number }): string },
  episodeNumber: number,
  title: string,
): string => {
  const label = m.series_studio_episode_label({ number: episodeNumber })
  const trimmed = title.trim()
  return !trimmed || trimmed === label || trimmed.startsWith(label) ? label : `${label} · ${trimmed}`
}

/**
 * The episode's own chrome, floating over whatever the stage happens to
 * be. It sits in the same place across all four stages, so moving from
 * a document to a canvas never moves the controls out from under the
 * pointer, and each stage carries a dot for what is already done.
 */
export const episodeStageLabel = (
  m: ReturnType<typeof useMessages>,
  stage: EpisodeStage,
): string =>
  stage === 'script' ? m.series_studio_episode_tab_script()
    : stage === 'assets' ? m.series_studio_episode_tab_assets()
      : stage === 'storyboard' ? m.series_studio_episode_tab_storyboard()
        : m.series_studio_episode_tab_video()

type SyncStatus = ReturnType<typeof useCanvasStore.getState>['yjsConnectionStatus']

/** One glyph per state, so the shape still reads where the color does not. */
const syncIndicator: Record<SyncStatus, { icon: typeof CloudCheck; className: string }> = {
  connected: { className: 'text-warning', icon: CloudUpload },
  connecting: { className: 'text-warning', icon: CloudUpload },
  disconnected: { className: 'text-destructive', icon: CloudOff },
  synced: { className: 'text-success', icon: CloudCheck },
}

/**
 * Whether the episode canvas has reached the server: green cloud with a check
 * once synced, amber while edits are on their way, red when offline. A status,
 * not a control — it takes focus only so keyboard users can read its label.
 */
function CanvasSyncStatus() {
  const m = useMessages()
  const status = useCanvasStore((state) => state.yjsConnectionStatus)
  const { className, icon: Icon } = syncIndicator[status]
  const label = status === 'synced'
    ? m.workflow_canvas_synced()
    : status === 'disconnected' ? m.workflow_canvas_offline() : m.workflow_canvas_syncing()
  return (
    <HoverTooltip label={label} portal side="bottom">
      <span
        aria-label={label}
        className="flex size-7 flex-none items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)"
        data-status={status}
        data-testid="episode-sync-status"
        role="status"
        tabIndex={0}
      >
        <Icon aria-hidden="true" className={cn('size-4 transition-colors', className)} />
      </span>
    </HoverTooltip>
  )
}

/** Invites people to this episode's canvas; the dialog itself is permission-aware. */
function EpisodeShareButton({ workflowId }: { workflowId: string }) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  const label = m.collaboration_share_tooltip()
  return (
    <>
      <HoverTooltip disabled={open} label={label} portal side="bottom">
        <button aria-label={label} className={linkClassName} onClick={() => setOpen(true)} type="button">
          <UserRoundPlus aria-hidden="true" size={16} />
        </button>
      </HoverTooltip>
      <ShareDialog onOpenChange={setOpen} open={open} resourceId={workflowId} resourceType="workflow" />
    </>
  )
}

export function EpisodeStageNav({
  activeStage,
  assetsConfirmed,
  storyboardConfirmed,
  episode,
  neighbors,
  onSelectStage,
  projectId,
}: EpisodeStageNavProps) {
  const m = useMessages()
  const states = episodeStageStates(episode)
  states.assets = assetsConfirmed ? 'done' : episode.assetCount > 0 ? 'active' : 'todo'
  states.storyboard = storyboardConfirmed ? 'done' : episode.hasStoryboard ? 'active' : 'todo'
  const heading = episodeHeading(m, episode.episodeNumber, episode.title)
  const stageStates = EPISODE_STAGES.map(stage => states[stage]).join(':')
  const containerRef = useRef<HTMLDivElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const identityRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLSpanElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const [wrapped, setWrapped] = useState(false)
  const agentSessionId = useMemo(() => agentReturnSession({ projectId }), [projectId])

  useLayoutEffect(() => {
    const container = containerRef.current
    const nav = navRef.current
    const identity = identityRef.current
    const title = titleRef.current
    const tabs = tabsRef.current
    const actions = actionsRef.current
    if (!container || !nav || !identity || !title || !tabs || !actions) return

    // Measure the contents independently of the current row arrangement. A short
    // episode title can fit beside the stages where a longer one needs two rows.
    const measure = () => {
      const navStyle = getComputedStyle(nav)
      const titleWidth = Math.min(title.scrollWidth, Number.parseFloat(getComputedStyle(title).maxWidth))
      const identityWidth = identity.children[0]!.getBoundingClientRect().width + titleWidth
        + Number.parseFloat(getComputedStyle(identity).columnGap)
      const tabsWidth = [...tabs.children].reduce((width, tab) => width + tab.getBoundingClientRect().width, 0)
        + Number.parseFloat(getComputedStyle(tabs).columnGap) * (tabs.children.length - 1)
      const chromeWidth = Number.parseFloat(navStyle.paddingLeft) + Number.parseFloat(navStyle.paddingRight)
        + Number.parseFloat(navStyle.borderLeftWidth) + Number.parseFloat(navStyle.borderRightWidth)
        + Number.parseFloat(navStyle.columnGap) * 2
      setWrapped(Math.ceil(identityWidth + tabsWidth + actions.getBoundingClientRect().width + chromeWidth) > container.clientWidth)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    for (const element of [container, title, actions, ...tabs.children]) observer?.observe(element)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [heading, stageStates, activeStage, m, neighbors.previous?.id, neighbors.next?.id])

  return (
    <div className="w-full min-w-0" ref={containerRef}>
      <nav className={cn(navClassName, wrapped
        ? 'w-full grid-cols-[minmax(0,1fr)_auto]'
        : 'w-fit grid-cols-[minmax(0,max-content)_auto_auto]')} data-testid="episode-stage-nav" data-wrapped={wrapped} ref={navRef}>
        <div className="flex min-w-0 items-center gap-1" ref={identityRef}>
          {/* Back to the list this episode came from, not to the script; or to the agent conversation it was opened from. */}
          {agentSessionId ? <Link aria-label={m.agent_back_to_session()} title={m.agent_back_to_session()} className={linkClassName} params={{ sessionId: agentSessionId }} to="/agents/s/$sessionId">
            <ArrowLeft aria-hidden="true" size={16} />
          </Link> : <Link
            aria-label={m.series_studio_back_to_episodes()}
            className={linkClassName}
            params={{ projectId }}
            search={{ stage: 'episodes' as const }}
            to="/studio/$projectId"
          >
            <ArrowLeft aria-hidden="true" size={16} />
          </Link>}
          <span className={titleClassName} ref={titleRef} title={heading}>
            {heading}
          </span>
        </div>
        <div className={cn('flex min-w-0 flex-wrap items-center gap-0.5', wrapped ? 'order-3 col-span-2' : 'order-2')} data-testid="episode-stage-tabs" ref={tabsRef}>
          {EPISODE_STAGES.map((stage) => (
            <button
              aria-current={activeStage === stage ? 'step' : undefined}
              className={tabClassName(activeStage === stage)}
              key={stage}
              onClick={() => onSelectStage(stage)}
              type="button"
            >
              {states[stage] === 'done'
                ? <span aria-hidden="true" className={doneDotClassName} />
                : states[stage] === 'active'
                  ? <span aria-hidden="true" className={activeDotClassName} />
                  : null}
              {episodeStageLabel(m, stage)}
            </button>
          ))}
        </div>
        <div className={cn('flex flex-none items-center gap-1', wrapped ? 'order-2' : 'order-3')} ref={actionsRef}>
          <span aria-hidden="true" className={dividerClassName} />
          {/* The canvas stages edit the live canvas, so they carry its sync
              state and the way to bring someone else onto it. */}
          {activeStage === 'assets' || activeStage === 'cut' ? (
            <>
              <CanvasSyncStatus />
              <EpisodeShareButton workflowId={episode.workflowId} />
            </>
          ) : null}
          {/* The full canvas comes back to the stage you left, shot videos
              included — it is the stage most likely to send you there. */}
          <HoverTooltip label={m.series_studio_open_full_canvas()} portal side="bottom">
            <Link
              aria-label={m.series_studio_open_full_canvas()}
              className={linkClassName}
              params={{ workflowId: episode.workflowId }}
              search={{ returnTab: activeStage }}
              to="/canvas/$workflowId"
            >
              <Frame aria-hidden="true" size={16} />
            </Link>
          </HoverTooltip>
          {/* Stepping between episodes keeps the stage: you are comparing the same
              piece of work across episodes, not restarting from the script. */}
          {neighbors.previous ? (
            <Button asChild size="icon-sm" variant="ghost">
              <Link
                aria-label={m.series_studio_episode_previous()}
                params={{ episodeId: neighbors.previous.id, projectId }}
                search={{ tab: activeStage }}
                to="/studio/$projectId/$episodeId"
              >
                <ChevronLeft aria-hidden="true" />
              </Link>
            </Button>
          ) : null}
          {neighbors.next ? (
            <Button asChild size="icon-sm" variant="ghost">
              <Link
                aria-label={m.series_studio_episode_next()}
                params={{ episodeId: neighbors.next.id, projectId }}
                search={{ tab: activeStage }}
                to="/studio/$projectId/$episodeId"
              >
                <ChevronRight aria-hidden="true" />
              </Link>
            </Button>
          ) : null}
        </div>
      </nav>
    </div>
  )
}
