import { useEffect, useState, type ReactNode } from 'react'
import { Wand2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { Spinner } from '@mina/ui/components/spinner'
import { Textarea } from '@mina/ui/components/textarea'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { toast } from 'sonner'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import type { WorkspacePanelProps } from '../../../agent-session/domain/panel-registry'
import { StyleProfileEditor, useStyleProfileDraft } from '../../../series-studio/components/style/StyleProfileEditor'
import { useStyleProfile } from '../../../series-studio/hooks/use-style-profile'
import type { ProductionView } from '../production-view'
import { PanelFrame } from './PanelFrame'

/**
 * The style every image and video is rendered under, edited in place. A save is a new version, as
 * in the studio; shots compiled under the previous one are then out of date and the agent brings
 * them up to date.
 */
export function StylePanel({ session, onAsk }: WorkspacePanelProps) {
  const m = useMessages()
  return <PanelFrame session={session} empty={m.agent_production_style_empty()}>{view => <div className="grid gap-4">
    <StyleBody view={view} ask={view.overview.style ? <StyleRequest selection={[{ kind: 'style', id: view.workspace.projectId, label: m.agent_production_artifact_style() }]} onAsk={onAsk} /> : null} />
  </div>}</PanelFrame>
}

function StyleBody({ view, ask }: { view: ProductionView; ask: ReactNode }) {
  const m = useMessages()
  const scope = { type: 'project' as const, id: view.workspace.projectId }
  const style = useStyleProfile(scope, undefined)
  const editor = useStyleProfileDraft(style.profile)
  const [saving, setSaving] = useState(false)
  const version = view.overview.style?.version
  // The agent writes the style in its own conversation: a new version in the workspace facts is the signal to read it again.
  const { refresh } = style
  useEffect(() => { if (version !== undefined) void refresh() }, [version, refresh])
  const stale = view.overview.style?.staleShots ?? 0
  if (style.isLoading) return <Spinner className="size-4 text-muted-foreground" />
  if (!style.profile || !editor.draft) return <p className="m-0 text-sm text-muted-foreground">{m.agent_production_style_empty()}</p>
  const save = async () => {
    if (!editor.request || !editor.valid || saving) return
    const submitted = editor.draft
    setSaving(true)
    try {
      const saved = (await style.save.mutateAsync(editor.request)).item
      editor.settle(saved, submitted)
      toast.success(m.agent_production_style_saved())
    } catch (error) {
      toast.error(getErrorMessage(error, m.studio_style_save_conflict()))
    } finally { setSaving(false) }
  }
  return <section className="grid gap-3" aria-label={m.agent_production_artifact_style()}>
    <div className="flex min-h-7 items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground tabular-nums">
        v{style.profile.version ?? 1}{stale ? ` · ${m.agent_production_shots_stale({ count: stale })}` : ''}
      </span>
      {editor.dirty ? <div className="flex items-center gap-1">
        <Button size="xs" variant="ghost" className="text-muted-foreground" disabled={saving} onClick={editor.reset}>{m.common_cancel()}</Button>
        <Button size="xs" disabled={!editor.valid || saving} onClick={() => void save()}>{saving ? <Spinner className="size-3" /> : null}{m.common_save()}</Button>
      </div> : ask}
    </div>
    <StyleProfileEditor draft={editor.draft} update={editor.update} disabled={saving} />
  </section>
}

/** The style changed by the agent, from what the person says: adjusted where it is, or set anew. */
function StyleRequest({ selection, onAsk }: { selection: ReadonlyArray<{ kind: string; id: string; label?: string }>; onAsk: WorkspacePanelProps['onAsk'] }) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  const [basis, setBasis] = useState<'adjust' | 'new'>('adjust')
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const send = async () => {
    if (!note.trim() && basis === 'adjust') return
    setSending(true)
    const text = basis === 'adjust' ? m.agent_production_style_request_adjust({ note: note.trim() }) : m.agent_production_style_request_new({ note: note.trim() || m.agent_production_style_request_by_brief() })
    const sent = await onAsk({ text, selection })
    setSending(false)
    if (sent) { setOpen(false); setNote(''); toast.success(m.agent_production_ask_sent()) }
  }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button size="xs" variant="ghost"><Wand2 aria-hidden="true" />{m.agent_production_ask_agent()}</Button></PopoverTrigger>
    <PopoverContent align="end" className="grid w-80 gap-3 p-3">
      <ToggleGroup type="single" size="sm" value={basis} onValueChange={value => { if (value === 'adjust' || value === 'new') setBasis(value) }} className="justify-start" aria-label={m.agent_production_ask_agent()}>
        <HoverTooltip label={m.agent_production_style_adjust_hint()}><ToggleGroupItem value="adjust" className="h-7 rounded-full px-3 text-xs">{m.agent_production_style_adjust()}</ToggleGroupItem></HoverTooltip>
        <HoverTooltip label={m.agent_production_style_new_hint()}><ToggleGroupItem value="new" className="h-7 rounded-full px-3 text-xs">{m.agent_production_style_new()}</ToggleGroupItem></HoverTooltip>
      </ToggleGroup>
      <Textarea value={note} autoFocus aria-label={m.agent_production_ask_style()} placeholder={m.agent_production_ask_style()} className="min-h-16 resize-none text-sm" onChange={event => setNote(event.target.value)} />
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{m.common_cancel()}</Button>
        <Button size="sm" disabled={sending || (basis === 'adjust' && !note.trim())} onClick={() => void send()}>{m.agent_production_ask_send()}</Button>
      </div>
    </PopoverContent>
  </Popover>
}
