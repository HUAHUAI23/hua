/**
 * A prompt package as a flat stack of two sheets: modules are its rows, each
 * a switch and a line of text. The new-package variant is the same stack,
 * empty, with the small add mark the canvas board uses — so both boards read
 * as one family.
 */
export function PromptPackageGeometry({ className, rows = 3, variant = 'package' }: {
  className?: string
  /** How many module rows to draw (0–3); an empty package is an empty sheet. */
  rows?: number
  variant?: 'new' | 'package'
}) {
  const drawn = Math.max(0, Math.min(3, rows))
  return (
    <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 320 180">
      <rect x="100" y="30" width="144" height="112" rx="6" fill="var(--dsw-alias-bg-base)" stroke="var(--dsw-alias-border-l2)" />
      <rect x="84" y="40" width="152" height="112" rx="6" fill="var(--dsw-alias-bg-base)" stroke="var(--dsw-alias-border-l2)" />
      <path d="M84 60h152" stroke="var(--dsw-alias-border-l2)" />
      <path d="M96 50h28" stroke="var(--dsw-alias-border-l2)" strokeWidth="2" strokeLinecap="round" />
      {variant === 'new' ? (
        <path d="M152 106h16m-8-8v16" stroke="var(--dsw-alias-label-tertiary)" strokeWidth="1.5" strokeLinecap="round" />
      ) : (
        [0, 1, 2].slice(0, drawn).map((index) => {
          const y = 80 + index * 22
          return (
            <g key={index}>
              <rect x="98" y={y - 4.5} width="17" height="9" rx="4.5" fill="var(--dsw-alias-label-tertiary)" />
              <circle cx="110.5" cy={y} r="3" fill="var(--dsw-alias-bg-base)" />
              <path d={`M126 ${y}h${[86, 64, 76][index]}`} stroke="var(--dsw-alias-border-l2)" strokeWidth="2" strokeLinecap="round" />
            </g>
          )
        })
      )}
    </svg>
  )
}
