import { useEffect, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Check, CircleAlert, Clock, MessageSquarePlus, RotateCw } from 'lucide-react'
import { FREE_CHAT_LIMITS, type FreeChatPreset } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Spinner } from '@mina/ui/components/spinner'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { freeChatClient } from '../../api/free-chat-client'
import { freeChatKeys } from '../../api/free-chat-keys'
import { usePresetAutosave } from '../../api/use-preset-autosave'
import { PresetCreativeStarters } from './PresetCreativeStarters'

// Document fields read as text: a tonal shift on hover and focus, never a boxed outline.
const inlineFieldClassName = 'h-auto min-w-0 rounded-md border-transparent bg-transparent px-2 shadow-none hover:bg-accent focus-visible:border-transparent focus-visible:bg-sidebar focus-visible:ring-0'

/** A creative writing surface with visible version/actions and independently scrolling content. */
export function PresetEditor({ presetId, registerFlush }: { presetId: string; registerFlush(flush: (() => Promise<boolean>) | undefined): void }) {
  const m = useMessages()
  const preset = useQuery({ queryKey: freeChatKeys.preset(presetId), queryFn: () => freeChatClient.presets.get(presetId) })
  if (preset.isError) return <div role="alert" className="grid h-full content-center justify-items-center gap-3 p-8 text-sm text-muted-foreground">
    <p>{getErrorMessage(preset.error, m.free_chat_action_failed())}</p>
    <Button variant="outline" onClick={() => void preset.refetch()}>{m.free_chat_retry()}</Button>
  </div>
  if (!preset.data) return <div className="grid h-full place-items-center p-8"><Spinner className="size-4 text-muted-foreground" /></div>
  return <LoadedPresetEditor preset={preset.data} registerFlush={registerFlush} />
}

function LoadedPresetEditor({ preset, registerFlush }: { preset: FreeChatPreset; registerFlush(flush: (() => Promise<boolean>) | undefined): void }) {
  const m = useMessages()
  const navigate = useNavigate()
  const writing = useRef<HTMLTextAreaElement>(null)
  const { value, status, error, edit: set, flush } = usePresetAutosave(preset)
  useEffect(() => { registerFlush(flush); return () => registerFlush(undefined) }, [flush, registerFlush])
  const saveLabel = status === 'saving' ? m.free_chat_preset_saving()
    : status === 'waiting' ? m.free_chat_preset_save_waiting()
    : status === 'error' ? m.free_chat_preset_save_failed()
    : status === 'invalid' ? m.free_chat_preset_name_required()
    : m.free_chat_preset_saved_state()
  const needsAttention = status === 'error' || status === 'invalid'
  const max = FREE_CHAT_LIMITS.systemPromptChars

  return <section onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) void flush() }} aria-label={m.free_chat_preset_editor()} className="flex h-full min-h-0 flex-col overflow-hidden">
    <div className="mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col gap-5 px-4 py-6 sm:px-8 lg:py-8">
      <div className="grid flex-none grid-cols-1 items-start gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-6">
        <div className="grid min-w-0 gap-1">
          <Label htmlFor="preset-name" className="sr-only">{m.free_chat_preset_name()}</Label>
          <Input id="preset-name" autoFocus={preset.name === m.free_chat_preset_new_name() && !preset.systemPrompt} value={value.name} maxLength={FREE_CHAT_LIMITS.presetNameChars} placeholder={m.free_chat_preset_name_placeholder()}
            onChange={event => set({ name: event.target.value })} className={cn(inlineFieldClassName, 'py-1 text-xl leading-8 font-semibold tracking-tight')} />
          <Label htmlFor="preset-summary" className="sr-only">{m.free_chat_preset_summary()}</Label>
          <Input id="preset-summary" value={value.summary} maxLength={FREE_CHAT_LIMITS.presetSummaryChars} placeholder={m.free_chat_preset_summary_placeholder()}
            onChange={event => set({ summary: event.target.value })} className={cn(inlineFieldClassName, 'py-1 text-sm text-foreground-secondary')} />
        </div>
        <div data-preset-toolbar className="flex flex-wrap items-center gap-2 px-2 sm:mt-1 sm:justify-end sm:px-0">
          {/* Save state and revision share one quiet cluster; the glyph keeps a fixed size so changing states never shift the row. */}
          <div className="flex h-8 items-center rounded-md border border-border-subtle bg-background">
            <HoverTooltip label={saveLabel}>
              <span role="status" aria-live="polite" tabIndex={0}
                className={cn('grid size-8 place-items-center rounded-l-md outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft)', needsAttention ? 'text-destructive' : status === 'saved' ? 'text-success' : 'text-muted-foreground')}>
                {status === 'saving' ? <Spinner aria-hidden="true" role="presentation" className="size-3.5" />
                  : needsAttention ? <CircleAlert aria-hidden="true" className="size-4" />
                  : status === 'waiting' ? <Clock aria-hidden="true" className="size-4" /> : <Check aria-hidden="true" className="size-4" />}
                <span className="sr-only">{saveLabel}</span>
              </span>
            </HoverTooltip>
            <span aria-hidden="true" className="h-4 w-px bg-border" />
            {/* The revision speaks for itself; only lanes on an older one add information, shown in place. */}
            <span className="inline-flex h-8 items-center gap-1.5 px-2.5 text-xs text-foreground-secondary tabular-nums">
              <span>{m.free_chat_preset_revision({ revision: preset.revision })}</span>
              {preset.lanesOnOlderRevision ? <span className="text-muted-foreground">· {m.free_chat_preset_older_lanes({ count: preset.lanesOnOlderRevision })}</span> : null}
            </span>
          </div>
          <Button className="ml-auto sm:ml-0" disabled={!value.name.trim()} onClick={() => void flush().then(saved => { if (saved) void navigate({ to: '/chat', search: { preset: preset.id } }) })}><MessageSquarePlus />{m.free_chat_preset_try()}</Button>
        </div>
        {needsAttention ? <div className="flex items-center gap-2 px-2 text-xs text-destructive sm:col-span-2">
          <p title={error ? getErrorMessage(error, m.free_chat_action_failed()) : undefined}>{saveLabel}</p>
          {status === 'error' ? <Button variant="ghost" size="sm" onClick={() => void flush()}><RotateCw />{m.free_chat_retry()}</Button> : null}
        </div> : null}
      </div>
      <div data-preset-scroll="content" className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
        {!value.systemPrompt.trim() ? <PresetCreativeStarters onSelect={starter => { set({ systemPrompt: starter.systemPrompt,
          ...(value.name === m.free_chat_preset_new_name() ? { name: starter.name } : {}), ...(!value.summary.trim() ? { summary: starter.summary } : {}) }); writing.current?.focus({ preventScroll: true }) }} /> : null}
        <div className="flex min-h-64 flex-1 flex-col gap-2">
          <div className="flex flex-none items-center justify-between gap-2 px-2">
            <Label htmlFor="preset-system" className="text-sm font-medium text-foreground-secondary">{m.free_chat_preset_system()}</Label>
            <span className={cn('text-xs text-muted-foreground tabular-nums', value.systemPrompt.length > max * 0.9 && 'text-warning')}>{m.free_chat_chars_of({ count: value.systemPrompt.length, max })}</span>
          </div>
          <Textarea ref={writing} id="preset-system" value={value.systemPrompt} maxLength={max} placeholder={m.free_chat_preset_system_placeholder()} onChange={event => set({ systemPrompt: event.target.value })}
            className="min-h-52 flex-1 resize-none overflow-y-auto overscroll-contain bg-sidebar px-4 py-3 font-sans text-sm leading-7 hover:bg-muted field-sizing-fixed [scrollbar-gutter:stable]" />
        </div>
      </div>
    </div>
  </section>
}
