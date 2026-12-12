import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import { cn } from '@mina/ui/lib/utils'

import { DocEyebrow } from './doc-blocks'
import type { DocOutlineEntry } from '../docs/PipelineGuide'

interface DocDialogProps {
  children: ReactNode
  closeLabel: string
  lede: string
  onOpenChange(open: boolean): void
  open: boolean
  outline: DocOutlineEntry[]
  outlineLabel: string
  title: string
}

const fullScreenDialogClassName = cn(
  'inset-0 left-0 top-0 h-dvh max-h-dvh w-screen max-w-none translate-x-0 translate-y-0',
  'grid grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-none bg-background p-0 ring-0',
  'sm:max-w-none',
)

/**
 * A full-screen reading surface for one document.
 *
 * The page reads as a single scroll rather than tabs, so a first-time reader
 * meets the ideas in the order they build on each other. The outline is a way
 * back for someone returning to look one thing up — it tracks the section in
 * view rather than acting as navigation that hides the rest.
 *
 * Headings run larger here than the product's chrome scale: this is a reading
 * surface, and long-form text needs the hierarchy to be visible at a glance.
 */
export function DocDialog({
  children,
  closeLabel,
  lede,
  onOpenChange,
  open,
  outline,
  outlineLabel,
  title,
}: DocDialogProps) {
  // The dialog body arrives through a portal, so it is not attached yet when
  // this component's effects first run. A callback ref reports the node when
  // it actually lands, which is what the scroll listener has to wait for.
  const [scrollNode, setScrollNode] = useState<HTMLDivElement | null>(null)
  const [activeId, setActiveId] = useState(outline[0]?.id ?? '')
  // The outline is rebuilt on every render, so the effect keys off the ids
  // themselves — otherwise the effect tears down and rebuilds continuously
  // and the active section never settles.
  const outlineKey = outline.map((entry) => entry.id).join()

  useEffect(() => {
    if (!open || !scrollNode) return

    const sections = outlineKey
      .split(',')
      .map((id) => scrollNode.querySelector(`#${id}`))
      .filter((section): section is Element => section !== null)
    if (sections.length === 0) return

    let frame = 0
    const sync = () => {
      frame = 0
      // The section being read is the last one to have started above a line a
      // third of the way down — not simply the topmost one on screen, which
      // stays true of the previous section long after it has scrolled past.
      const line = scrollNode.getBoundingClientRect().top + scrollNode.clientHeight * 0.3
      let next = sections[0]!.id
      for (const section of sections) {
        if (section.getBoundingClientRect().top <= line) next = section.id
      }
      // The last section can be too short to ever reach the line, so the end
      // of the scroll always belongs to it.
      const atEnd = scrollNode.scrollTop + scrollNode.clientHeight >= scrollNode.scrollHeight - 2
      setActiveId(atEnd ? sections[sections.length - 1]!.id : next)
    }

    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(sync)
    }
    sync()
    scrollNode.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scrollNode.removeEventListener('scroll', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [open, outlineKey, scrollNode])

  const scrollTo = useCallback((id: string) => {
    scrollNode?.querySelector(`#${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [scrollNode])

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className={fullScreenDialogClassName} showCloseButton={false}>
        <header className="flex h-12 min-w-0 flex-none items-center justify-between gap-3 border-b border-border px-4">
          <DialogHeader className="min-w-0 gap-0">
            <DialogTitle className="truncate font-mono text-micro font-semibold uppercase tracking-[0.16em] text-foreground-quaternary">
              {title}
            </DialogTitle>
            <DialogDescription className="sr-only">{lede}</DialogDescription>
          </DialogHeader>
          <DialogClose
            aria-label={closeLabel}
            className="inline-flex size-7 flex-none items-center justify-center rounded-md border border-transparent text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <X aria-hidden="true" className="size-4" />
          </DialogClose>
        </header>

        <div className="min-h-0 overflow-y-auto" ref={setScrollNode}>
          <div className="mx-auto flex w-full max-w-6xl gap-12 px-6 pb-24 pt-12 xl:px-10">
            <nav aria-label={outlineLabel} className="sticky top-8 hidden max-h-[calc(100dvh-7rem)] w-40 flex-none self-start overflow-y-auto xl:block">
              <DocEyebrow className="mb-3">{outlineLabel}</DocEyebrow>
              <ul className="m-0 flex list-none flex-col gap-px p-0">
                {outline.map((entry) => (
                  <li key={entry.id}>
                    <button
                      className={cn(
                        'w-full border-l-2 py-1.5 pl-3 text-left text-caption transition-colors',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
                        entry.id === activeId
                          ? 'border-primary font-medium text-foreground'
                          : 'border-border text-foreground-secondary hover:border-foreground-faint hover:text-foreground',
                      )}
                      onClick={() => scrollTo(entry.id)}
                      type="button"
                    >
                      {entry.label}
                    </button>
                  </li>
                ))}
              </ul>
            </nav>

            <article className="flex min-w-0 flex-1 flex-col gap-16">
              <header className="flex max-w-2xl flex-col gap-4">
                <h1 className="m-0 text-2xl font-semibold text-balance text-foreground">{title}</h1>
                <span aria-hidden="true" className="h-0.5 w-12 bg-primary" />
                <p className="m-0 text-sm leading-relaxed text-foreground-secondary">{lede}</p>
              </header>
              {children}
            </article>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
