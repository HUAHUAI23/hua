/** An empty artboard: one surface and the same small add mark as the action. */
export function CanvasGeometry({ className }: { className?: string }) {
  return <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 320 200">
    <rect x="80" y="48" width="160" height="104" rx="6" fill="var(--background)" stroke="var(--input)" />
    <path d="M80 68h160" stroke="var(--border)" />
    <path d="M92 58h26" stroke="var(--foreground-faint)" strokeWidth="2" strokeLinecap="round" />
    <path d="M152 110h16m-8-8v16" stroke="var(--foreground-quaternary)" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
}
