/** A quiet, flat board preview without texture or decorative connection paths. */
export function CanvasBoardGeometry({ className, compact = false }: {
  className?: string
  compact?: boolean
}) {
  if (compact) {
    return <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 160 80">
      <rect x="12" y="12" width="62" height="56" rx="3" fill="var(--muted)" />
      <path d="m18 56 14-16 12 10 10-8 13 14" stroke="var(--foreground-faint)" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M88 22h32m-32 12h56m-56 12h44" stroke="var(--foreground-faint)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  }
  return <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 320 200">
    <rect x="80" y="48" width="160" height="104" rx="6" fill="var(--background)" stroke="var(--input)" />
    <path d="M80 68h160" stroke="var(--border)" />
    <path d="M92 58h26" stroke="var(--foreground-faint)" strokeWidth="2" strokeLinecap="round" />
    <rect x="92" y="80" width="76" height="60" rx="3" fill="var(--muted)" />
    <path d="m100 126 18-18 14 12 12-10 16 16" stroke="var(--foreground-faint)" strokeWidth="1.2" strokeLinejoin="round" />
    <path d="M180 87h36m-36 12h48m-48 12h40" stroke="var(--foreground-faint)" strokeWidth="2" strokeLinecap="round" />
    <rect x="180" y="128" width="28" height="4" rx="2" fill="var(--border)" />
  </svg>
}
