import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import type { TaskCostEstimate } from '@mina/contracts/modules/tasks'
import type { ReactNode } from 'react'
import { BarChart2, ChevronDown, SlidersHorizontal } from 'lucide-react'

import { useMessages } from '../../../../app/i18n-provider'
import { RunControls, type RunAlternative } from '../../components/panels/RunControls'
import { useAvailableModelKeys } from '../api/use-available-model-keys'
import { AdvancedConfigGroup } from './AdvancedConfigGroup'
import {
  modelKey,
  useClientModelRegistry,
  type ClientModelSpec,
  type GenerationMode,
  type ModelCompatibilityMode,
} from '../registry/client-model-registry'
import type { NodeTaskFormApi } from '../form-context'

interface ModelConfigToolbarProps {
  assistantControl?: ReactNode
  advancedOpen: boolean
  canSubmit: boolean
  compatibilityMode: ModelCompatibilityMode
  form: NodeTaskFormApi
  generationMode: GenerationMode
  models?: ClientModelSpec[] | undefined
  onModelChange(spec: ClientModelSpec): void
  onRun(): void
  runAlternatives?: readonly RunAlternative[] | undefined
  runError?: string | undefined
  running?: boolean | undefined
  setAdvancedOpen(open: boolean): void
  spec: ClientModelSpec
  submitLabel?: string | undefined
  taskCost?: TaskCostEstimateState | undefined
  /** The host runs the node itself: no run button here. */
  hideRun?: boolean | undefined
}

export interface TaskCostEstimateState {
  estimate?: TaskCostEstimate | undefined
  error?: Error | undefined
  pending: boolean
}

const modeLabel = (mode: GenerationMode, m: ReturnType<typeof useMessages>): string => {
  if (mode === 'i2i') {
    return m.workflow_canvas_mode_image_text_to_image()
  }
  if (mode === 't2v') {
    return m.workflow_canvas_mode_text_to_video()
  }
  if (mode === 'i2v') {
    return m.workflow_canvas_mode_image_text_to_video()
  }
  return m.workflow_canvas_mode_text_to_image()
}

const toolbarClassName = 'mina-wc-config-toolbar grid w-full min-w-0 grid-cols-[minmax(10rem,auto)_minmax(0,1fr)_auto] items-center gap-1 rounded-md bg-surface-container-lowest p-1.5 text-foreground shadow-floating max-[760px]:grid-cols-1 max-[760px]:items-stretch'
const modelGroupClassName = 'flex min-w-0 items-center'
const paramGroupClassName = 'flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
const actionGroupClassName = 'flex flex-none items-center gap-1 ml-auto max-[760px]:ml-0 max-[760px]:justify-start'
const eyebrowClassName = 'sr-only'
const modelRowClassName = 'flex min-w-0 items-center'
const modelTriggerClassName = 'group flex min-w-0 items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent focus:outline-none'
const modelPopoverClassName = 'w-80 rounded-md bg-surface-container-lowest p-1.5 text-foreground shadow-floating'
const modeChipClassName = 'hidden'
/** Shared with the composer's own toolbar actions so they sit in this row as equals. */
export const toolbarIconButtonClassName = 'flex items-center justify-center size-9 rounded-md text-foreground-secondary hover:text-foreground hover:bg-accent transition-colors shadow-none data-[active=true]:bg-accent data-[active=true]:text-foreground'
const advancedPopoverClassName = 'nodrag nowheel nopan w-[min(360px,calc(100vw_-_24px))] overflow-hidden rounded-md border border-border bg-surface-container-lowest p-0 text-foreground shadow-floating'

const formatCost = (value: number): string =>
  Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, '')

export function ModelConfigToolbar({
  assistantControl,
  advancedOpen,
  canSubmit,
  compatibilityMode,
  form,
  generationMode,
  models,
  onModelChange,
  onRun,
  runAlternatives,
  runError,
  running,
  setAdvancedOpen,
  spec,
  submitLabel,
  hideRun = false,
  taskCost,
}: ModelConfigToolbarProps) {
  const m = useMessages()
  const registry = useClientModelRegistry()
  const availableModelKeys = useAvailableModelKeys()
  const compatible = models ?? registry.listModels(spec.key.kind, compatibilityMode)
  // Hide models without an active price; show everything until the catalog loads.
  const selectableModels = availableModelKeys
    ? compatible.filter((modelSpec) => availableModelKeys.has(modelKey(modelSpec.key)))
    : compatible
  const taskCostAmount = taskCost?.estimate
    ? taskCost.estimate.billingMode === 'byok' ? undefined : formatCost(taskCost.estimate.estimatedCost)
    : undefined
  const taskCostLabel = taskCost?.estimate?.billingMode === 'byok'
    ? m.ai_credentials_estimate_byok()
    : taskCostAmount
      ? m.workflow_canvas_estimated_cost_aria({ amount: taskCostAmount })
      : taskCost?.pending
        ? m.workflow_canvas_estimated_cost_loading()
        : taskCost?.error
          ? m.workflow_canvas_estimated_cost_unavailable()
          : undefined

  return (
    <div className={toolbarClassName}>
      <div className={modelGroupClassName}>
        <span className={eyebrowClassName}>{m.workflow_canvas_model()}</span>
        <div className={modelRowClassName}>
          <DropdownMenu>
            <DropdownMenuTrigger className={modelTriggerClassName}>
              <BarChart2 className="size-4 text-foreground-secondary" />
              <span>{spec.displayName}</span>
              <ChevronDown className="size-3.5 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent className={modelPopoverClassName} align="start" sideOffset={12}>
              {selectableModels.length ? (
                selectableModels.map((modelSpec) => (
                  <DropdownMenuItem
                    key={modelKey(modelSpec.key)}
                    className="flex items-center p-3 rounded-md hover:bg-accent cursor-pointer mb-0.5 last:mb-0"
                    onClick={() => onModelChange(modelSpec)}
                  >
                    <div className="flex items-center justify-center size-8 rounded-md bg-surface-container-high mr-3">
                      <BarChart2 className="size-4 text-foreground" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-foreground">{modelSpec.displayName}</div>
                      <div className="text-micro font-medium text-muted-foreground uppercase tracking-wider mt-0.5">
                        {modelSpec.key.provider}
                      </div>
                    </div>
                  </DropdownMenuItem>
                ))
              ) : (
                <div className="p-3 text-sm text-foreground-secondary">{m.workflow_canvas_no_compatible_models()}</div>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <span className={modeChipClassName}>{modeLabel(generationMode, m)}</span>
        </div>
      </div>

      <div className={paramGroupClassName}>
        {spec.BasicFields ? <spec.BasicFields fields="params" form={form} /> : null}
      </div>

      <div className={actionGroupClassName}>
        {assistantControl}
        <Popover open={advancedOpen} onOpenChange={setAdvancedOpen}>
          <HoverTooltip disabled={advancedOpen} label={m.workflow_canvas_advanced_settings()} side="top" sideOffset={10}>
            <PopoverTrigger
              className={toolbarIconButtonClassName}
              data-active={advancedOpen ? 'true' : undefined}
              aria-label={m.workflow_canvas_advanced_settings()}
            >
              <SlidersHorizontal className="size-[1.1rem]" />
            </PopoverTrigger>
          </HoverTooltip>
          <PopoverContent
            align="end"
            className={advancedPopoverClassName}
            data-mina-canvas-ignore="true"
            side="top"
            sideOffset={16}
          >
            <AdvancedConfigGroup form={form} spec={spec} />
          </PopoverContent>
        </Popover>
        {hideRun ? null : <RunControls
          alternatives={runAlternatives}
          compact
          disabled={!canSubmit}
          error={runError}
          label={submitLabel}
          onRun={onRun}
          running={running}
          tooltip={taskCostLabel}
          tooltipLabel={taskCostLabel}
        />}
      </div>
    </div>
  )
}
