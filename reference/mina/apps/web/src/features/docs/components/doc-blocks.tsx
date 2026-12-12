import type { ReactNode } from 'react'
import { cn } from '@mina/ui/lib/utils'

/**
 * The shared vocabulary every doc page is built from.
 *
 * The layout system is deliberate: a mono label above each heading, cells
 * separated by hairlines rather than boxed with gaps, and a lot of vertical
 * air. Those carry the reference-document feel; the typeface and palette stay
 * on the product's tokens so a doc reads as part of Mina rather than a
 * separate site.
 */

export function DocEyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn('m-0 font-mono text-micro font-semibold uppercase tracking-[0.16em] text-foreground-quaternary', className)}>
      {children}
    </p>
  )
}

interface DocSectionProps {
  children: ReactNode
  eyebrow: string
  id: string
  lede?: string
  title: string
}

export function DocSection({ children, eyebrow, id, lede, title }: DocSectionProps) {
  return (
    <section className="flex scroll-mt-20 flex-col gap-4" id={id}>
      <div className="flex max-w-2xl flex-col gap-1.5">
        <DocEyebrow>{eyebrow}</DocEyebrow>
        <h2 className="m-0 text-lg font-semibold text-balance text-foreground">{title}</h2>
        {lede ? <p className="m-0 text-sm leading-relaxed text-foreground-secondary">{lede}</p> : null}
      </div>
      {children}
    </section>
  )
}

/** Hairline-separated cells. Columns collapse to one on narrow screens. */
export function DocGrid({ children, columns }: { children: ReactNode; columns: 2 | 3 | 4 }) {
  return (
    <div
      className={cn(
        'grid gap-px border border-border bg-border',
        columns === 2 && 'md:grid-cols-2',
        columns === 3 && 'md:grid-cols-3',
        columns === 4 && 'sm:grid-cols-2 lg:grid-cols-4',
      )}
    >
      {children}
    </div>
  )
}

export function DocCell({ accent, children }: { accent?: boolean; children: ReactNode }) {
  return (
    <article className={cn('flex flex-col gap-2.5 p-5', accent ? 'bg-muted' : 'bg-card')}>
      {children}
    </article>
  )
}

export function DocCellTitle({ children }: { children: ReactNode }) {
  return <h3 className="m-0 text-sm font-semibold text-foreground">{children}</h3>
}

export function DocCellBody({ children }: { children: ReactNode }) {
  return <p className="m-0 text-sm leading-relaxed text-foreground-secondary">{children}</p>
}

/** A marker as it appears in storyboard text, so users recognize it on sight. */
export function DocCode({ children }: { children: string }) {
  return (
    <code className="rounded-sm border border-border bg-muted px-1 py-px font-mono text-xs text-foreground">
      {children}
    </code>
  )
}

/** Three segments; the tone is semantic, not decorative. */
export function DocMeter({ filled, tone }: { filled: 1 | 2 | 3; tone: 'strong' | 'mid' | 'weak' }) {
  const toneClass = tone === 'strong' ? 'bg-success' : tone === 'mid' ? 'bg-warning' : 'bg-destructive'
  return (
    <span aria-hidden="true" className="flex gap-px">
      {[0, 1, 2].map((index) => (
        <span className={cn('h-1 w-5', index < filled ? toneClass : 'bg-border')} key={index} />
      ))}
    </span>
  )
}

export function DocCallout({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="flex max-w-2xl flex-col gap-1.5 border-l-2 border-primary bg-card py-4 pl-5 pr-5">
      <DocEyebrow>{label}</DocEyebrow>
      <p className="m-0 text-sm leading-relaxed text-foreground">{children}</p>
    </div>
  )
}

export function DocTable({ children, headings }: { children: ReactNode; headings: string[] }) {
  return (
    <div className="overflow-x-auto border border-border">
      <table className="w-full min-w-3xl border-collapse text-sm">
        <thead>
          <tr>
            {headings.map((heading) => (
              <th
                className="whitespace-nowrap border-b border-border bg-muted px-4 py-3 text-left font-mono text-micro font-semibold uppercase tracking-[0.14em] text-foreground-quaternary"
                key={heading}
                scope="col"
              >
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

/** A numbered stage: the ordinal is information, not decoration. */
export function DocStep({ accent, children, ordinal, title }: {
  accent?: boolean
  children: ReactNode
  ordinal: string
  title: string
}) {
  return (
    <article className={cn('flex flex-col gap-3 p-5', accent ? 'bg-muted' : 'bg-card')}>
      <p className="m-0 flex items-center gap-2.5 font-mono text-micro font-semibold tracking-[0.12em] text-primary">
        {ordinal}
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
      </p>
      <DocCellTitle>{title}</DocCellTitle>
      <dl className="m-0 flex flex-col gap-2.5">{children}</dl>
    </article>
  )
}

export function DocField({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div>
      <dt className="mb-0.5 font-mono text-micro font-semibold uppercase tracking-[0.12em] text-foreground-quaternary">
        {label}
      </dt>
      <dd className="m-0 text-sm leading-relaxed text-foreground-secondary">{children}</dd>
    </div>
  )
}

/** One beat of a worked example: label, verbatim text, and what it shows. */
export function DocBeat({ body, label, note }: { body: string; label: string; note?: string | undefined }) {
  return (
    <article className="flex flex-col gap-2 bg-card p-5">
      <DocEyebrow>{label}</DocEyebrow>
      <pre className="m-0 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground">
        {body}
      </pre>
      {note ? (
        <p className="m-0 text-caption leading-relaxed text-foreground-secondary">
          <span aria-hidden="true" className="mr-1 font-semibold text-primary">→</span>
          {note}
        </p>
      ) : null}
    </article>
  )
}

export function DocStack({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-px border border-border bg-border">{children}</div>
}
