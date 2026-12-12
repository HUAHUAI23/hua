import type { MarketKind } from '@mina/contracts/modules/market'

/** What the front sheet carries: plain cover lines, the add mark, an owned check or a flag. */
export type MarketMark = 'listing' | 'add' | 'owned' | 'flag'

/**
 * The market drawn the way the boards draw their covers: flat sheets with token strokes, no texture
 * and no motion. Two packages sit behind a front one, so an empty market reads as a shelf waiting to
 * be filled rather than a blank frame.
 */
export function MarketShelfGeometry({ className, mark }: { className?: string; mark: MarketMark }) {
  return (
    <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 320 172">
      <Sheet x={44} y={58} width={108} height={86} />
      <Sheet x={168} y={58} width={108} height={86} />
      <rect x="98" y="30" width="124" height="112" rx="6" fill="var(--background)" stroke="var(--input)" />
      <rect x="106" y="38" width="108" height="56" rx="3" fill="var(--muted)" />
      <path d="M106 108h64" stroke="var(--foreground-faint)" strokeWidth="2" strokeLinecap="round" />
      <path d="M106 120h44" stroke="var(--border)" strokeWidth="2" strokeLinecap="round" />
      <rect x="186" y="114" width="28" height="12" rx="6" fill="var(--muted)" />
      {mark === 'add' ? <path d="M152 66h16m-8-8v16" stroke="var(--foreground-quaternary)" strokeWidth="1.5" strokeLinecap="round" /> : null}
      {mark === 'owned' ? <>
        <circle cx="160" cy="66" r="11" fill="var(--background)" stroke="var(--input)" />
        <path d="m155 66 3.5 3.5L165 63" stroke="var(--foreground-quaternary)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </> : null}
      {mark === 'flag' ? <path d="M155 76V57m0 0h11l-2.5 4.5L166 66h-11" stroke="var(--foreground-quaternary)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /> : null}
      {mark === 'listing' ? <path d="M144 72l9-10 7 7 5-5 11 8" stroke="var(--foreground-faint)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /> : null}
    </svg>
  )
}

function Sheet({ x, y, width, height }: { x: number; y: number; width: number; height: number }) {
  return <g>
    <rect x={x} y={y} width={width} height={height} rx="6" fill="var(--background)" stroke="var(--border)" />
    <path d={`M${x + 10} ${y + height - 18}h${width * 0.4}`} stroke="var(--border)" strokeWidth="2" strokeLinecap="round" />
  </g>
}

/**
 * A listing without a cover yet: one flat sheet whose rows follow the package's kind — stage dots
 * for a script method, module switches for studio prompts — the same marks the two package boards use.
 */
export function MarketPackageGlyph({ className, kind }: { className?: string; kind: MarketKind }) {
  return (
    <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 96 64">
      <rect width="96" height="64" fill="var(--muted)" />
      <rect x="22" y="12" width="52" height="42" rx="3" fill="var(--background)" stroke="var(--border)" />
      <path d="M22 20h52" stroke="var(--border)" />
      <path d="M27 16.5h10" stroke="var(--foreground-faint)" strokeWidth="1.5" strokeLinecap="round" />
      {[0, 1, 2].map(row => {
        const y = 28 + row * 8
        return <g key={row}>
          {kind === 'script'
            ? <circle cx="30" cy={y} r="1.75" fill="var(--foreground-quaternary)" />
            : <rect x="27" y={y - 2} width="7" height="4" rx="2" fill="var(--foreground-quaternary)" />}
          <path d={`M38 ${y}h${[26, 19, 23][row]}`} stroke="var(--foreground-faint)" strokeWidth="1.5" strokeLinecap="round" />
        </g>
      })}
    </svg>
  )
}
