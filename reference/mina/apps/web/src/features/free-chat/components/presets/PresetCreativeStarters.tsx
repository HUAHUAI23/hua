import { ArrowUpRight } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'

export interface CreativeStarter { name: string; summary: string; systemPrompt: string }

type StarterKind = 'prose' | 'character' | 'outline' | 'script'

/** Creative tasks seed editable prompts; existing writing is never replaced by this surface. */
export function PresetCreativeStarters({ onSelect }: { onSelect(starter: CreativeStarter): void }) {
  const m = useMessages()
  const starters: Array<CreativeStarter & { kind: StarterKind }> = [
    { kind: 'prose', name: m.free_chat_creative_prose(), summary: m.free_chat_creative_prose_hint(), systemPrompt: m.free_chat_creative_prose_prompt() },
    { kind: 'character', name: m.free_chat_creative_character(), summary: m.free_chat_creative_character_hint(), systemPrompt: m.free_chat_creative_character_prompt() },
    { kind: 'outline', name: m.free_chat_creative_outline(), summary: m.free_chat_creative_outline_hint(), systemPrompt: m.free_chat_creative_outline_prompt() },
    { kind: 'script', name: m.free_chat_creative_script(), summary: m.free_chat_creative_script_hint(), systemPrompt: m.free_chat_creative_script_prompt() },
  ]
  return <section aria-label={m.free_chat_creative_starters()} className="grid flex-none gap-3">
    <div className="grid gap-0.5 px-2">
      <h2 className="text-sm font-medium text-foreground-secondary">{m.free_chat_creative_starters()}</h2>
      <p className="text-xs leading-5 text-muted-foreground">{m.free_chat_creative_starters_hint()}</p>
    </div>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {starters.map(({ kind, ...starter }) => <Button key={starter.name} variant="ghost" aria-label={starter.name} aria-description={starter.summary} onClick={() => onSelect(starter)}
        className="group/starter relative h-auto min-w-0 flex-col items-stretch justify-start gap-0 overflow-hidden border-border-subtle bg-background p-0 text-left font-normal whitespace-normal hover:border-border hover:bg-background">
        <FormatSketch kind={kind} />
        <span className="grid min-w-0 gap-0.5 px-3 pt-2.5 pb-3">
          <span className="truncate text-sm leading-5 font-medium text-foreground">{starter.name}</span>
          <span className="truncate text-xs leading-5 text-muted-foreground">{starter.summary}</span>
        </span>
        <ArrowUpRight aria-hidden="true" className="absolute top-2 right-2 size-3 text-muted-foreground opacity-0 transition-opacity group-hover/starter:opacity-100 group-focus-visible/starter:opacity-100 max-sm:hidden" />
      </Button>)}
    </div>
  </section>
}

/** A rule of the sketch: hairline-grey text, or a darker heading line. */
function Line({ className, strong = false }: { className?: string; strong?: boolean }) {
  return <span className={cn('block h-1 rounded-full transition-colors', strong ? 'h-1.5 bg-foreground-faint group-hover/starter:bg-foreground-quaternary' : 'bg-input group-hover/starter:bg-foreground-faint', className)} />
}

/**
 * A miniature page in the shape of what the starter writes — paragraphs, a profile, a nested
 * outline, screenplay layout. Flat token lines on a sheet rising from a quiet well: it tells the
 * formats apart at a glance and carries no decoration beyond that.
 */
function FormatSketch({ kind }: { kind: StarterKind }) {
  return <span aria-hidden="true" className="relative block h-[4.5rem] overflow-hidden border-b border-border-subtle bg-sidebar">
    <span className="absolute inset-x-5 top-3 bottom-0 grid content-start gap-1.5 rounded-t-sm border border-b-0 border-border bg-background px-3 pt-2.5 transition-colors group-hover/starter:border-input">
      {kind === 'prose' ? <>
        <Line strong className="mb-0.5 w-2/5" />
        <Line className="ml-2.5" />
        <Line />
        <Line className="w-4/5" />
        <Line className="ml-2.5" />
      </> : kind === 'character' ? <>
        <span className="flex items-center gap-2">
          <span className="size-4 flex-none rounded-full bg-muted ring-1 ring-border transition-colors group-hover/starter:bg-border" />
          <span className="grid flex-1 gap-1"><Line strong className="w-1/2" /><Line className="w-1/3" /></span>
        </span>
        <span className="flex gap-1.5"><Line className="w-1/5" /><Line className="flex-1" /></span>
        <span className="flex gap-1.5"><Line className="w-1/5" /><Line className="w-3/5" /></span>
      </> : kind === 'outline' ? <>
        <span className="flex items-center gap-1.5"><span className="size-1.5 flex-none rounded-full bg-foreground-faint" /><Line strong className="w-1/2" /></span>
        <span className="ml-3 flex items-center gap-1.5"><span className="size-1 flex-none rounded-full bg-input" /><Line className="w-3/5" /></span>
        <span className="ml-3 flex items-center gap-1.5"><span className="size-1 flex-none rounded-full bg-input" /><Line className="w-2/5" /></span>
        <span className="flex items-center gap-1.5"><span className="size-1.5 flex-none rounded-full bg-foreground-faint" /><Line strong className="w-2/5" /></span>
      </> : <>
        <Line strong className="w-3/5" />
        <Line className="w-4/5" />
        <Line strong className="mx-auto mt-0.5 w-1/5" />
        <Line className="mx-auto w-1/2" />
        <Line className="mx-auto w-2/5" />
      </>}
    </span>
  </span>
}
