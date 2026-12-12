/**
 * Safe, token-based source rows for unified and split story-document diffs.
 * Prism returns React token props; source text is never injected as HTML.
 */
import { Highlight, type PrismTheme, type RenderProps, type Token } from 'prism-react-renderer'
import { cn } from '@mina/ui/lib/utils'

import type {
  DiffAlignedRow,
  DiffInlineRange,
  DiffPresentationLine,
} from '../domain/document-diff-presentation'

export interface UnifiedDiffSourceRow {
  afterNumber?: number
  beforeNumber?: number
  text: string
}

const syntaxTheme: PrismTheme = {
  plain: { backgroundColor: 'transparent', color: 'var(--foreground)' },
  styles: [
    { types: ['title', 'important', 'keyword', 'tag'], style: { color: 'var(--primary)', fontWeight: '600' } },
    { types: ['bold'], style: { color: 'var(--foreground)', fontWeight: '600' } },
    { types: ['italic'], style: { color: 'var(--foreground-secondary)', fontStyle: 'italic' } },
    { types: ['url', 'string', 'attr-value'], style: { color: 'var(--success)' } },
    { types: ['code', 'variable', 'number'], style: { color: 'var(--warning)' } },
    { types: ['punctuation', 'operator'], style: { color: 'var(--muted-foreground)' } },
    { types: ['comment', 'blockquote'], style: { color: 'var(--foreground-quaternary)', fontStyle: 'italic' } },
  ],
}

const toneClasses = {
  context: 'bg-background',
  delete: 'border-l-2 border-destructive/45 bg-destructive/5 text-foreground',
  insert: 'border-l-2 border-success/45 bg-success/5 text-foreground',
} as const

const lineOffsets = (lines: readonly { text: string }[]): number[] => {
  let offset = 0
  return lines.map((line) => {
    const current = offset
    offset += line.text.length + 1
    return current
  })
}

const overlaps = (start: number, end: number, ranges: readonly DiffInlineRange[]): boolean =>
  ranges.some((range) => start < range.end && end > range.start)

function HighlightedTokens({
  getTokenProps,
  inlineRanges = [],
  lineOffset,
  lineText,
  tokens,
  tone,
}: {
  getTokenProps: RenderProps['getTokenProps']
  inlineRanges?: readonly DiffInlineRange[]
  lineOffset: number
  lineText: string
  tokens: Token[]
  tone: keyof typeof toneClasses
}) {
  let tokenOffset = lineOffset
  const storyboardDirective = /^#shot\b/i.test(lineText)
  return (
    <code className={cn('min-w-0 whitespace-pre-wrap break-words', storyboardDirective && 'font-semibold text-primary')}>
      {tokens.map((token, index) => {
        const start = tokenOffset
        tokenOffset += token.content.length
        const highlighted = overlaps(start, tokenOffset, inlineRanges)
        const props = getTokenProps({
          className: cn(
            highlighted && tone === 'insert' && 'rounded-sm bg-success/15 font-medium text-foreground',
            highlighted && tone === 'delete' && 'rounded-sm bg-destructive/12 font-medium text-foreground line-through decoration-destructive/60',
          ),
          token,
        })
        return <span {...props} key={`${index}-${start}`} />
      })}
    </code>
  )
}

export function UnifiedDiffSourceBlock({
  ariaLabel,
  inlineRanges,
  rows,
  sign,
  tone,
}: {
  ariaLabel: string
  inlineRanges?: readonly DiffInlineRange[]
  rows: UnifiedDiffSourceRow[]
  sign: '' | '+' | '−'
  tone: keyof typeof toneClasses
}) {
  const code = rows.map((row) => row.text).join('\n')
  const offsets = lineOffsets(rows)
  if (rows.length === 0) return null
  return (
    <Highlight code={code} language="markdown" theme={syntaxTheme}>
      {({ getTokenProps, tokens }) => (
        <div aria-label={ariaLabel} className={cn('font-mono text-xs leading-5', toneClasses[tone])} role="group">
          {rows.map((row, index) => (
            <div
              className="grid min-h-6 grid-cols-[2.75rem_2.75rem_1.25rem_minmax(0,1fr)] border-b border-border/35 last:border-b-0"
              key={`${row.beforeNumber ?? 'x'}-${row.afterNumber ?? 'x'}-${index}`}
            >
              <span aria-hidden="true" className="select-none border-r border-border/45 px-2 text-right text-[10px] text-muted-foreground/75 tabular-nums">{row.beforeNumber ?? ''}</span>
              <span aria-hidden="true" className="select-none border-r border-border/45 px-2 text-right text-[10px] text-muted-foreground/75 tabular-nums">{row.afterNumber ?? ''}</span>
              <span aria-hidden="true" className={cn('select-none text-center font-semibold', tone === 'delete' && 'text-destructive', tone === 'insert' && 'text-success')}>{sign}</span>
              <span className="min-w-0 px-2">
                <HighlightedTokens
                  getTokenProps={getTokenProps}
                  {...(inlineRanges ? { inlineRanges } : {})}
                  lineOffset={offsets[index] ?? 0}
                  lineText={row.text}
                  tokens={tokens[index] ?? []}
                  tone={tone}
                />
              </span>
            </div>
          ))}
        </div>
      )}
    </Highlight>
  )
}

const splitCode = (rows: DiffAlignedRow[], side: 'before' | 'after'): string =>
  rows.map((row) => row[side]?.text ?? '').join('\n')

const splitLines = (rows: DiffAlignedRow[], side: 'before' | 'after'): DiffPresentationLine[] =>
  rows.map((row) => row[side] ?? { number: 0, text: '' })

export function SplitDiffSourceBlock({
  afterAriaLabel,
  afterRanges,
  beforeAriaLabel,
  beforeRanges,
  context = false,
  rows,
}: {
  afterAriaLabel: string
  afterRanges?: readonly DiffInlineRange[]
  beforeAriaLabel: string
  beforeRanges?: readonly DiffInlineRange[]
  context?: boolean
  rows: DiffAlignedRow[]
}) {
  const beforeLines = splitLines(rows, 'before')
  const afterLines = splitLines(rows, 'after')
  const beforeOffsets = lineOffsets(beforeLines)
  const afterOffsets = lineOffsets(afterLines)
  if (rows.length === 0) return null
  return (
    <Highlight code={splitCode(rows, 'before')} language="markdown" theme={syntaxTheme}>
      {(beforeHighlight) => (
        <Highlight code={splitCode(rows, 'after')} language="markdown" theme={syntaxTheme}>
          {(afterHighlight) => (
            <div className="font-mono text-xs leading-5">
              {rows.map((row, index) => (
                <div className="grid grid-cols-2 border-b border-border/35 last:border-b-0" key={`split-${index}`}>
                  <div aria-label={beforeAriaLabel} className={cn('grid min-h-6 min-w-0 grid-cols-[3rem_1.25rem_minmax(0,1fr)] border-r border-border', context ? toneClasses.context : toneClasses.delete)}>
                    <span aria-hidden="true" className="select-none border-r border-border/45 px-2 text-right text-[10px] text-muted-foreground/75 tabular-nums">{row.before?.number ?? ''}</span>
                    <span aria-hidden="true" className={cn('select-none text-center font-semibold', !context && row.before && 'text-destructive')}>{!context && row.before ? '−' : ''}</span>
                    <span className="min-w-0 px-2">
                      {row.before ? (
                        <HighlightedTokens
                          getTokenProps={beforeHighlight.getTokenProps}
                          {...(beforeRanges ? { inlineRanges: beforeRanges } : {})}
                          lineOffset={beforeOffsets[index] ?? 0}
                          lineText={row.before.text}
                          tokens={beforeHighlight.tokens[index] ?? []}
                          tone={context ? 'context' : 'delete'}
                        />
                      ) : <span aria-hidden="true">&nbsp;</span>}
                    </span>
                  </div>
                  <div aria-label={afterAriaLabel} className={cn('grid min-h-6 min-w-0 grid-cols-[3rem_1.25rem_minmax(0,1fr)]', context ? toneClasses.context : toneClasses.insert)}>
                    <span aria-hidden="true" className="select-none border-r border-border/45 px-2 text-right text-[10px] text-muted-foreground/75 tabular-nums">{row.after?.number ?? ''}</span>
                    <span aria-hidden="true" className={cn('select-none text-center font-semibold', !context && row.after && 'text-success')}>{!context && row.after ? '+' : ''}</span>
                    <span className="min-w-0 px-2">
                      {row.after ? (
                        <HighlightedTokens
                          getTokenProps={afterHighlight.getTokenProps}
                          {...(afterRanges ? { inlineRanges: afterRanges } : {})}
                          lineOffset={afterOffsets[index] ?? 0}
                          lineText={row.after.text}
                          tokens={afterHighlight.tokens[index] ?? []}
                          tone={context ? 'context' : 'insert'}
                        />
                      ) : <span aria-hidden="true">&nbsp;</span>}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Highlight>
      )}
    </Highlight>
  )
}
