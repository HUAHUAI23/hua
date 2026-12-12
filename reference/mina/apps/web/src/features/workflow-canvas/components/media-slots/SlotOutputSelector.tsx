import { Input } from '@mina/ui/components/input'
import { SelectField } from '@mina/ui/components/select-field'
import type { NodeMediaSlotItem, NodeOutputSelector } from '@mina/contracts/modules/media'
import { useMessages } from '../../../../app/i18n-provider'

interface SlotOutputSelectorProps {
  item: NodeMediaSlotItem
  onChange(item: NodeMediaSlotItem): void
}

const selectorRoles = ['generated_image', 'generated_video', 'first_frame', 'last_frame', 'video_cover'] as const satisfies readonly NodeOutputSelector['role'][]

type RunOutputSource = Extract<NodeMediaSlotItem['source'], { resolve: 'run_output' }>

const isSelectorRole = (value: string): value is typeof selectorRoles[number] =>
  selectorRoles.some((role) => role === value)

const isRunOutputSource = (source: NodeMediaSlotItem['source']): source is RunOutputSource =>
  source.type === 'node_output' && source.resolve === 'run_output'

export function SlotOutputSelector({ item, onChange }: SlotOutputSelectorProps) {
  const m = useMessages()

  if (!isRunOutputSource(item.source)) {
    return null
  }
  const source = item.source
  const selector = source.selector
  const roleLabels = { generated_image: m.ui_output_generated_image(), generated_video: m.ui_output_generated_video(), first_frame: m.ui_output_first_frame(), last_frame: m.ui_output_last_frame(), video_cover: m.ui_output_video_cover() }
  return (
    <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-2">
      <SelectField
        aria-label={m.workflow_canvas_output_role()}
        value={selector.role}
        onValueChange={(role) => {
          if (isSelectorRole(role)) {
            onChange({ ...item, source: { ...source, selector: { ...selector, role } } })
          }
        }}
        options={selectorRoles.map(role => ({ value: role, label: roleLabels[role] }))}
      />
      <Input
        aria-label={m.workflow_canvas_output_index()}
        className="min-h-10 w-[72px] rounded-md border-0 bg-surface-container-high px-2.5 py-2 text-foreground outline-0 focus:bg-background focus:shadow-sm"
        min={0}
        type="number"
        value={selector.index}
        onChange={(event) =>
          onChange({
            ...item,
            source: {
              ...source,
              selector: { ...selector, index: Math.max(0, Number(event.target.value) || 0) },
            },
          })
        }
      />
    </div>
  )
}
