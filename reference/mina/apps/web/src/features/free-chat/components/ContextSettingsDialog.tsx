import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { DEFAULT_AUTO_COMPACTION, type AutoCompaction } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Label } from '@mina/ui/components/label'
import { Switch } from '@mina/ui/components/switch'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { PresetNumberField } from '../../../components/form/PresetNumberField'
import { getErrorMessage } from '../../../lib/http'
import { AccountModelPicker } from '../../language-models/components/AccountModelPicker'
import { useModelPreferences } from '../../language-models/hooks/use-language-models'
import { freeChatClient } from '../api/free-chat-client'
import { upsertLane, useSaveAccountCompaction } from '../api/use-free-chat'
import { laneTitle } from '../domain/lane-label'
import { useConversationController } from './conversation-context'
import { DetailToggle } from './NewLaneDialog'

type Scope = 'conversation' | 'lane'
const scopeItemClassName = 'h-7 flex-1 px-2 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'

/**
 * Rolling compaction (docs/design/free-chat/01 §3.7): past N uncompacted turns, the next send folds
 * all but the last K into a summary. Set for this conversation, or for one lane on its own.
 */
export function ContextSettingsDialog() {
  const m = useMessages()
  const c = useConversationController()
  const client = useQueryClient()
  const models = useModelPreferences({})
  const saveDefault = useSaveAccountCompaction()
  const conversation = c.conversation
  const lane = c.activeLane
  const [scope, setScope] = useState<Scope>(lane?.autoCompaction ? 'lane' : 'conversation')
  const conversationValue = conversation?.autoCompaction ?? conversation?.accountAutoCompaction ?? DEFAULT_AUTO_COMPACTION
  const [values, setValues] = useState<Record<Scope, AutoCompaction>>({ conversation: conversationValue, lane: lane?.autoCompaction ?? conversationValue })
  const [laneFollows, setLaneFollows] = useState(!lane?.autoCompaction)
  const [asDefault, setAsDefault] = useState(false)
  const [pending, setPending] = useState(false)
  const value = values[scope]
  const editable = scope === 'conversation' || !laneFollows
  const set = (next: Partial<AutoCompaction>) => setValues(current => {
    const merged = { ...current[scope], ...next }
    return { ...current, [scope]: { ...merged, keepRecentTurns: Math.min(merged.keepRecentTurns, merged.afterTurns - 1) } }
  })

  const save = async () => {
    setPending(true)
    try {
      await c.updateConversation.mutateAsync({ autoCompaction: values.conversation })
      if (lane) upsertLane(client, c.id, await freeChatClient.lanes.update(c.id, lane.id, { autoCompaction: laneFollows ? null : values.lane }))
      if (asDefault) await saveDefault.mutateAsync(values.conversation)
      c.setSettingsOpen(false)
      toast.success(m.free_chat_settings_saved())
    } catch (error) { toast.error(getErrorMessage(error, m.free_chat_action_failed())) } finally { setPending(false) }
  }

  const conversationSummary = values.conversation.enabled
    ? m.free_chat_settings_follow_summary_on({ after: values.conversation.afterTurns, keep: values.conversation.keepRecentTurns })
    : m.free_chat_settings_follow_summary_off()

  return <Dialog open onOpenChange={open => { if (!open && !pending) c.setSettingsOpen(false) }}>
    <DialogContent closeLabel={m.common_cancel()} className="gap-5 sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{m.free_chat_context_settings()}</DialogTitle>
        <DialogDescription>{m.free_chat_compaction_settings_hint()}</DialogDescription>
      </DialogHeader>
      {lane ? <ToggleGroup type="single" value={scope} aria-label={m.free_chat_settings_scope()} className="w-full gap-0.5 rounded-md bg-muted p-0.5"
        onValueChange={next => { if (next) setScope(next as Scope) }}>
        <ToggleGroupItem value="conversation" className={scopeItemClassName}>{m.free_chat_settings_scope_conversation()}</ToggleGroupItem>
        <ToggleGroupItem value="lane" className={scopeItemClassName}>{m.free_chat_settings_scope_lane({ lane: laneTitle(lane, m.free_chat_lane_word()) })}</ToggleGroupItem>
      </ToggleGroup> : null}
      <div className="grid gap-4">
        {scope === 'lane' ? <SettingRow title={m.free_chat_settings_lane_follow()} hint={m.free_chat_settings_lane_follow_hint()}
          control={<Switch aria-label={m.free_chat_settings_lane_follow()} checked={laneFollows} onCheckedChange={setLaneFollows} />} /> : null}
        {/* A lane that follows shows what it follows, instead of a greyed-out copy of the form. */}
        {!editable ? <p className="rounded-md bg-muted px-3 py-2.5 text-xs leading-5 text-foreground-secondary">{conversationSummary}</p> : <>
          <SettingRow title={m.free_chat_auto_compaction()} hint={m.free_chat_auto_compaction_hint()}
            control={<Switch aria-label={m.free_chat_auto_compaction()} checked={value.enabled} onCheckedChange={enabled => set({ enabled })} />} />
          {value.enabled ? <div className="grid gap-4 border-t border-border pt-4">
            <CompactionPreview after={value.afterTurns} keep={value.keepRecentTurns} />
            <Field label={m.free_chat_auto_after()}>
              <PresetNumberField ariaLabel={m.free_chat_auto_after()} value={value.afterTurns} min={4} max={200} customStart={40} suffix={m.free_chat_turns_unit()}
                presets={[10, 20, 30].map(count => ({ value: count, label: m.free_chat_turns({ count }) }))} onChange={next => set({ afterTurns: next ?? 20 })} />
            </Field>
            <Field label={m.free_chat_auto_keep()}>
              <PresetNumberField ariaLabel={m.free_chat_auto_keep()} value={value.keepRecentTurns} min={0} max={value.afterTurns - 1} customStart={8} suffix={m.free_chat_turns_unit()}
                presets={[2, 4, 6].filter(count => count < value.afterTurns).map(count => ({ value: count, label: m.free_chat_turns({ count }) }))} onChange={next => set({ keepRecentTurns: next ?? 0 })} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={m.free_chat_compress_detail()}><DetailToggle value={value.detail} onChange={detail => set({ detail })} /></Field>
              {models.data ? <Field label={m.free_chat_compress_model()}>
                <AccountModelPicker data={models.data} label={m.free_chat_compress_model()} value={value.model ?? null} emptyLabel={m.free_chat_model_follow()}
                  onChange={model => setValues(current => { const { model: _model, ...rest } = current[scope]; return { ...current, [scope]: model ? { ...rest, model } : rest } })} />
              </Field> : null}
            </div>
            <p className="text-xs leading-5 text-muted-foreground">{m.free_chat_auto_explain({ after: value.afterTurns, keep: value.keepRecentTurns, every: Math.max(1, value.afterTurns - value.keepRecentTurns) })}</p>
          </div> : <p className="text-xs leading-5 text-muted-foreground">{m.free_chat_auto_off_hint()}</p>}
        </>}
      </div>
      <DialogFooter className="sm:items-center sm:justify-between">
        {scope === 'conversation' ? <Label className="flex items-center gap-2 text-sm font-normal text-foreground-secondary">
          <Checkbox checked={asDefault} onCheckedChange={next => setAsDefault(next === true)} />
          {m.free_chat_settings_as_default()}
        </Label> : <span />}
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button variant="ghost" disabled={pending} onClick={() => c.setSettingsOpen(false)}>{m.common_cancel()}</Button>
          <Button disabled={pending} onClick={() => void save()}>{m.common_save()}</Button>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function SettingRow({ title, hint, control }: { title: string; hint: string; control: ReactNode }) {
  return <div className="flex items-start justify-between gap-4">
    <div className="grid gap-0.5">
      <p className="text-sm font-medium">{title}</p>
      <p className="text-xs leading-5 text-muted-foreground">{hint}</p>
    </div>
    <div className="pt-0.5">{control}</div>
  </div>
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="grid min-w-0 content-start gap-1.5">
    <span className="text-xs text-muted-foreground">{label}</span>
    {children}
  </div>
}

/**
 * The numbers made visible: of the turns that trigger a compaction, the earlier ones become one
 * summary and the latest stay verbatim. Widths follow the real proportions.
 */
function CompactionPreview({ after, keep }: { after: number; keep: number }) {
  const m = useMessages()
  const folded = Math.max(1, after - keep)
  const cells = keep <= 12 ? Array.from({ length: keep }, (_, index) => index) : undefined
  return <figure className="grid gap-1.5" aria-label={m.free_chat_auto_preview_label()}>
    <div className="flex h-7 gap-0.5" aria-hidden="true">
      <div style={{ flexGrow: folded }} className="grid min-w-14 basis-0 place-items-center rounded-sm border border-dashed border-input bg-muted text-micro font-medium text-foreground-secondary">
        {m.free_chat_auto_preview_summary()}
      </div>
      {cells ? cells.map(index => <div key={index} className="flex-1 basis-0 rounded-sm bg-foreground-quaternary" />)
        : keep > 0 ? <div style={{ flexGrow: keep }} className="basis-0 rounded-sm bg-foreground-quaternary" /> : null}
    </div>
    <figcaption className="flex justify-between gap-3 text-xs text-muted-foreground tabular-nums">
      <span>{m.free_chat_auto_preview_folded({ count: after - keep })}</span>
      {keep > 0 ? <span>{m.free_chat_auto_preview_kept({ count: keep })}</span> : null}
    </figcaption>
  </figure>
}
