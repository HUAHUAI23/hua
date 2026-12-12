import type { FreeChatLane, ReferenceContent } from '@mina/contracts/modules/free-chat'
import { Checkbox } from '@mina/ui/components/checkbox'
import { SelectField } from '@mina/ui/components/select-field'

import { useMessages } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { useOutline } from '../api/use-free-chat'
import { defaultForm, type SourceChoice, type SourcePick } from '../domain/carry'
import { laneTitle } from '../domain/lane-label'
import { useConversationController } from './conversation-context'

/**
 * Pick history from any lane (docs/design/free-chat/01 §3.3): all, the recent turns, or turn by
 * turn; carried as real turns or as a reference transcript, the default following the preset rule.
 */
export function CarrySourcePicker({ lanes, presetId, sources, onChange }: {
  lanes: FreeChatLane[]
  presetId: string | null
  sources: Record<string, SourceChoice>
  onChange(laneId: string, source: SourceChoice): void
}) {
  const m = useMessages()
  const controller = useConversationController()
  const outline = useOutline(controller.id, Object.values(sources).some(source => source.pick === 'turns'))
  const pickOptions: Array<{ value: SourcePick; label: string }> = [
    { value: 'all', label: m.free_chat_pick_all() }, { value: 'recent', label: m.free_chat_pick_recent() },
    { value: 'turns', label: m.free_chat_pick_turns() }, { value: 'skip', label: m.free_chat_pick_skip() },
  ]
  return <div className="grid gap-2">
    {lanes.map(lane => {
      const source = sources[lane.id] ?? { pick: 'skip', turns: 6, userOrders: [], content: 'both' }
      const fallback = defaultForm(lane, presetId)
      const form = source.form ?? fallback
      const questions = (outline.data?.items ?? []).filter(item => item.laneId === lane.id)
      const formOptions = [
        { value: 'turns', label: fallback === 'turns' ? m.free_chat_form_turns_default() : m.free_chat_form_turns() },
        { value: 'reference', label: fallback === 'reference' ? m.free_chat_form_reference_default() : m.free_chat_form_reference() },
      ]
      return <div key={lane.id} className="grid gap-2 rounded-md border border-border-subtle bg-background px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm">{laneTitle(lane, m.free_chat_lane_word())}</span>
          <SelectField aria-label={m.free_chat_pick_label({ lane: laneTitle(lane, m.free_chat_lane_word()) })} className="h-8 w-28 border-0 bg-muted text-xs" value={source.pick} options={pickOptions}
            onValueChange={value => onChange(lane.id, { ...source, pick: value as SourcePick })} />
        </div>
        {source.pick === 'recent' ? <NumberStepper ariaLabel={m.free_chat_carry_recent_turns()} min={1} max={200} value={source.turns} suffix={m.free_chat_turns_unit()}
          onChange={value => onChange(lane.id, { ...source, turns: value ?? 1 })} /> : null}
        {source.pick !== 'skip' ? <div className="grid gap-2 sm:grid-cols-2">
          <SelectField aria-label={m.free_chat_form_label({ lane: laneTitle(lane, m.free_chat_lane_word()) })} className="h-8 w-full border-0 bg-muted text-xs" value={form} options={formOptions}
            onValueChange={value => { const { form: _form, ...rest } = source; onChange(lane.id, value === fallback ? rest : { ...rest, form: value as 'turns' | 'reference' }) }} />
          {form === 'reference' ? <SelectField aria-label={m.free_chat_content_label()} className="h-8 w-full border-0 bg-muted text-xs" value={source.content}
          options={[{ value: 'both', label: m.free_chat_content_both() }, { value: 'answers', label: m.free_chat_content_answers() }, { value: 'questions', label: m.free_chat_content_questions() }]}
          onValueChange={value => onChange(lane.id, { ...source, content: value as ReferenceContent })} /> : null}
        </div> : null}
        {source.pick === 'turns' ? <ul className="grid max-h-44 gap-px overflow-y-auto rounded-md bg-muted p-1">
          {questions.length ? questions.map(question => {
            const checked = source.userOrders.includes(question.orderIndex)
            return <li key={question.messageId}>
              <label className="flex min-h-7 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-xs hover:bg-accent">
                <Checkbox checked={checked} onCheckedChange={next => onChange(lane.id, { ...source,
                  userOrders: next ? [...source.userOrders, question.orderIndex] : source.userOrders.filter(order => order !== question.orderIndex) })} />
                <span className="min-w-0 flex-1 truncate">{question.preview || '…'}</span>
              </label>
            </li>
          }) : <li className="px-2 py-1.5 text-xs text-muted-foreground">{outline.isLoading ? m.free_chat_loading() : m.free_chat_pick_turns_empty()}</li>}
        </ul> : null}
      </div>
    })}
  </div>
}
