import { useSyncExternalStore } from 'react'
import type { Edit, EditClip, Take } from '@mina/contracts/modules/production/edit-protocol'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { Textarea } from '@mina/ui/components/textarea'
import { BetweenHorizontalStart, BetweenHorizontalEnd, Keyboard, Mic, MicOff, Replace, Scissors, SlidersHorizontal, Trash2 } from 'lucide-react'
import { useMessages } from '../../../../app/i18n-provider'
import { NumberStepper } from '../../../../components/form/NumberStepper'
import { splitPoint, timecode, trimAtPlayhead, trimClip, type PlaybackClock } from './timeline'

/** Only this compact toolbar subscribes to playback. The workbench and bin do not. */
export function ClipActions({ edit, takes, clip, count, clock, onTrim, onSplit, onDelete, onReplace, onChange }: {
  edit: Edit; takes: readonly Take[]; clip?: EditClip; count: number; clock: PlaybackClock
  onTrim(edge: 'in' | 'out'): void; onSplit(): void; onDelete(): void; onReplace(): void; onChange(clip: EditClip): void
}) {
  const m = useMessages(), position = useSyncExternalStore(clock.subscribe, clock.get)
  const take = takes.find(take => take.mediaObjectId === clip?.take.mediaObjectId)
  return <div className="grid gap-2" data-testid="clip-actions">
    <div className="flex min-h-8 flex-wrap items-center gap-1">
      <HoverTooltip label={m.agent_edit_split_shortcut()}><Button size="sm" variant="ghost" disabled={!splitPoint(edit, position, takes)} onClick={onSplit}><Scissors />{m.agent_edit_split_clip()}</Button></HoverTooltip>
      <HoverTooltip label={m.agent_edit_trim_start_hint()}><Button size="sm" variant="ghost" disabled={!clip || !trimAtPlayhead(edit, clip.id, 'in', position, takes)} onClick={() => onTrim('in')}><BetweenHorizontalStart />{m.agent_edit_trim_start()}</Button></HoverTooltip>
      <HoverTooltip label={m.agent_edit_trim_end_hint()}><Button size="sm" variant="ghost" disabled={!clip || !trimAtPlayhead(edit, clip.id, 'out', position, takes)} onClick={() => onTrim('out')}><BetweenHorizontalEnd />{m.agent_edit_trim_end()}</Button></HoverTooltip>
      <span className="mx-1 h-4 w-px bg-border" />
      <HoverTooltip label={m.agent_edit_delete_hint()}><Button size="sm" variant="ghost" disabled={!count} onClick={onDelete}><Trash2 />{m.agent_edit_ripple_delete()}</Button></HoverTooltip>
      {clip ? <>
        <HoverTooltip label={m.agent_edit_audio_hint()}><Button size="icon-sm" variant="ghost" aria-pressed={clip.audio === 'mute'} aria-label={clip.audio === 'mute' ? m.agent_edit_muted() : m.agent_edit_sound()} onClick={() => onChange({ ...clip, audio: clip.audio === 'mute' ? 'keep' : 'mute', lastEditedBy: 'person' })}>{clip.audio === 'mute' ? <MicOff /> : <Mic />}</Button></HoverTooltip>
        <HoverTooltip label={m.agent_edit_replace_take()}><Button size="icon-sm" variant="ghost" disabled={!clip.shotId} aria-label={m.agent_edit_replace_take()} onClick={onReplace}><Replace /></Button></HoverTooltip>
        <Popover>
          <PopoverTrigger asChild><Button size="sm" variant="ghost"><SlidersHorizontal />{m.agent_edit_precision()}</Button></PopoverTrigger>
          <PopoverContent align="end" className="grid max-h-[70dvh] w-80 gap-3 overflow-y-auto p-3">
            <div className="grid gap-1"><span className="text-sm font-medium">{m.agent_edit_precision()}</span><span className="text-xs text-muted-foreground">{m.agent_edit_source_range({ from: timecode(clip.in), to: timecode(clip.out), duration: timecode(clip.out - clip.in) })}</span></div>
            <div className="grid grid-cols-2 gap-2">{(['in', 'out'] as const).map(edge => <label key={edge} className="grid gap-1.5 text-xs text-muted-foreground">
              <span>{edge === 'in' ? m.agent_edit_in() : m.agent_edit_out()}</span>
              <NumberStepper ariaLabel={edge === 'in' ? m.agent_edit_in() : m.agent_edit_out()} min={edge === 'in' ? 0 : (clip.in + 1) / 1000} max={(edge === 'in' ? clip.out - 1 : take?.durationMs ?? clip.out) / 1000}
                step={1 / (take?.fps ?? 30)} precision={3} largeStep={1} suffix={m.agent_edit_seconds_unit()} value={clip[edge] / 1000}
                onChange={value => { if (value !== undefined) onChange(trimClip(clip, edge, value * 1000, take?.durationMs ?? clip.out, take?.fps)) }} />
            </label>)}</div>
            <ClipEffects clip={clip} first={edit.clips.indexOf(clip) === 0} onChange={onChange} />
            <Textarea maxLength={2000} aria-label={m.agent_edit_note()} placeholder={m.agent_edit_note_placeholder()} value={clip.note} rows={2} onChange={event => onChange({ ...clip, note: event.target.value, lastEditedBy: 'person' })} />
          </PopoverContent>
        </Popover>
      </> : null}
    </div>
    <div className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1" aria-live="polite">
        {clip ? <><span className="font-medium text-foreground">{m.agent_edit_clip({ index: edit.clips.indexOf(clip) + 1 })}</span><span className="tabular-nums">{m.agent_edit_source_range({ from: timecode(clip.in), to: timecode(clip.out), duration: timecode(clip.out - clip.in) })}</span></> : <span>{count ? m.agent_edit_selected_count({ count }) : m.agent_edit_select_hint()}</span>}
      </div>
      <Popover>
        <PopoverTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={m.agent_edit_shortcuts()}><Keyboard /></Button></PopoverTrigger>
        <PopoverContent align="end" className="w-80 p-3 text-xs leading-6 text-muted-foreground"><p className="m-0 font-medium text-foreground">{m.agent_edit_shortcuts()}</p>{m.agent_edit_keyboard_hint()}</PopoverContent>
      </Popover>
    </div>
  </div>
}

type Effect = 'zoom' | 'x' | 'y' | 'speed' | 'holdMs' | 'audioShiftMs' | 'dissolveMs'

/** Editing beyond the trim (docs/design/agent-plaza/40 §3.3); a neutral value removes the field. */
function ClipEffects({ clip, first, onChange }: { clip: EditClip; first: boolean; onChange(clip: EditClip): void }) {
  const m = useMessages()
  const reframe = clip.reframe ?? { zoom: 1, x: 0.5, y: 0.5 }
  const set = (effect: Effect, value: number | undefined) => {
    const next: EditClip = { ...clip, lastEditedBy: 'person' }
    if (effect === 'zoom' || effect === 'x' || effect === 'y') {
      const frame = { ...reframe, [effect]: value ?? (effect === 'zoom' ? 1 : 0.5) }
      if (frame.zoom > 1) next.reframe = frame; else delete next.reframe
    } else if (effect === 'speed') { if (value && value !== 1) next.speed = value; else delete next.speed }
    else { const ms = Math.round((value ?? 0) * 1000); if (ms) next[effect] = ms; else delete next[effect] }
    onChange(next)
  }
  const seconds = m.agent_edit_seconds_unit()
  const fields: Array<{ effect: Effect; label: string; min: number; max: number; step: number; precision: number; suffix: string; value: number; disabled?: boolean }> = [
    { effect: 'zoom', label: m.agent_edit_reframe_zoom(), min: 1, max: 4, step: 0.1, precision: 2, suffix: '×', value: reframe.zoom },
    { effect: 'speed', label: m.agent_edit_speed(), min: 0.25, max: 4, step: 0.05, precision: 2, suffix: '×', value: clip.speed ?? 1 },
    { effect: 'x', label: m.agent_edit_reframe_x(), min: 0, max: 1, step: 0.05, precision: 2, suffix: '', value: reframe.x, disabled: reframe.zoom <= 1 },
    { effect: 'y', label: m.agent_edit_reframe_y(), min: 0, max: 1, step: 0.05, precision: 2, suffix: '', value: reframe.y, disabled: reframe.zoom <= 1 },
    { effect: 'holdMs', label: m.agent_edit_hold(), min: 0, max: 10, step: 0.1, precision: 2, suffix: seconds, value: (clip.holdMs ?? 0) / 1000 },
    { effect: 'dissolveMs', label: m.agent_edit_dissolve(), min: 0, max: 3, step: 0.1, precision: 2, suffix: seconds, value: (clip.dissolveMs ?? 0) / 1000, disabled: first },
    { effect: 'audioShiftMs', label: m.agent_edit_audio_shift(), min: -5, max: 5, step: 0.1, precision: 2, suffix: seconds, value: (clip.audioShiftMs ?? 0) / 1000, disabled: first },
  ]
  return <div className="grid grid-cols-2 gap-2">{fields.map(field => <label key={field.effect} className="grid gap-1.5 text-xs text-muted-foreground">
    <HoverTooltip label={effectHint(m, field.effect)}><span className="w-fit">{field.label}</span></HoverTooltip>
    <NumberStepper ariaLabel={field.label} min={field.min} max={field.max} step={field.step} precision={field.precision} largeStep={field.step * 10} suffix={field.suffix || undefined}
      value={field.value} disabled={Boolean(field.disabled)} onChange={value => set(field.effect, value)} />
  </label>)}</div>
}

const effectHint = (m: ReturnType<typeof useMessages>, effect: Effect): string => ({
  zoom: m.agent_edit_reframe_hint(), x: m.agent_edit_reframe_hint(), y: m.agent_edit_reframe_hint(), speed: m.agent_edit_speed_hint(),
  holdMs: m.agent_edit_hold_hint(), dissolveMs: m.agent_edit_dissolve_hint(), audioShiftMs: m.agent_edit_audio_shift_hint(),
})[effect]
