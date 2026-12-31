/** ModelSpec controls for the generation dock. Popovers stay in the top layer above the scrolling dock. */
import { durationOptions } from '@hua/contracts'
import { useCallback, useId, useState, type ReactNode } from 'react'
import {
  IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconClockOutlineRegular,
  IconLayersOutlineRegular, IconSlidersTwoOutlineRegular, IconWindowOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { GenerationModelOption, ModelFrameSelector, ModelParamField, ModelParamOption } from '../types.ts'
import type { CanvasTranslate } from './node-registry.ts'
import { frameSelectionPatch, readFrameSelection } from './frame-selection.ts'
import { renderField, useParamDrafts, type ModelParamsFormProps } from './model-params-form.tsx'
import { resolveFieldValue } from './model-params.ts'
import css from './model-toolbar.module.css'

type Controls = ModelParamsFormProps

function Popup({ label, trigger, children, disabled, variant }: {
  label: string
  trigger: ReactNode
  children: ReactNode
  disabled: boolean
  variant: 'models' | 'service' | 'frame' | 'count' | 'advanced'
}) {
  const id = useId()
  return <div className={css.popup} data-picker={variant}>
    <button type="button" aria-label={label} title={label} disabled={disabled} popoverTarget={id}>
      {trigger}
      {variant !== 'advanced' && <IconChevronDownOutlineRegular size={14} />}
    </button>
    <div popover="auto" id={id} className={css.panel}>
      {children}
    </div>
  </div>
}

function closePicker(element: HTMLElement) {
  const panel = element.closest<HTMLElement>('[popover]')
  if (panel && typeof panel.hidePopover === 'function') panel.hidePopover()
}

/** Keep the same trigger mounted while a temporary service choice is priced. */
export function ServicePicker({ t, services, direct, selected, onSelect }: {
  t: CanvasTranslate
  services: readonly { id: string; name: string }[]
  direct: boolean
  selected: string
  onSelect: (id: string) => void
}) {
  const options = direct ? [{ id: '', name: t('autoService') }, ...services] : services
  return <Popup variant="service" label={t('generationService')} disabled={false}
    trigger={<span>{options.find(item => item.id === selected)?.name}</span>}>
    {options.map(item => <button type="button" key={item.id} aria-pressed={item.id === selected}
      onClick={event => {
        closePicker(event.currentTarget)
        if (item.id !== selected) onSelect(item.id)
      }}>
      {item.name}
      {item.id === selected && <IconCheckOutlineRegular size={14} />}
    </button>)}
  </Popup>
}

function modelName(model: GenerationModelOption) {
  return model.displayName.replace(/^(?:video|image)\/[^/]+\//, '')
}

/** Show provider and name for every media-compatible model of this node kind. */
export function ModelPicker({ models, selected, unavailable = false, disabled, t, onSelect }: {
  models: readonly GenerationModelOption[]
  selected: GenerationModelOption | undefined
  /** 节点保存的模型已不在目录中。 */
  unavailable?: boolean | undefined
  disabled: boolean
  t: CanvasTranslate
  onSelect: (model: GenerationModelOption) => void
}) {
  return <Popup variant="models" label={t('model')} disabled={disabled}
    trigger={<><IconLayersOutlineRegular size={16} /><span>{selected ? modelName(selected) : t(unavailable ? 'modelGone' : 'selectModel')}</span></>}>
    {models.length === 0 && <p>{t('noCompatible')}</p>}
    {models.map(model => <button key={model.key} type="button" disabled={disabled}
      data-model-key={model.key} aria-pressed={model.key === selected?.key}
      onClick={event => {
        closePicker(event.currentTarget)
        if (model.key !== selected?.key) onSelect(model)
      }}>
      <span><IconLayersOutlineRegular size={16} /></span>
      <span><span>{modelName(model)}</span><small>{model.key.split('/')[1]}</small></span>
      {model.key === selected?.key && <IconCheckOutlineRegular size={14} />}
    </button>)}
  </Popup>
}

function FramePicker({ frame, ui, values, onChange, disabled = false, t }: Controls & { frame: ModelFrameSelector }) {
  const selection = readFrameSelection(frame, { ...ui.defaults, ...values })
  const label = (option: ModelParamOption) => option.value === 'adaptive' || option.value === 'auto' ? t('automatic') : option.label
  const resolution = frame.resolutions.find(option => option.value === selection.resolution)
  const ratio = frame.ratios.find(option => option.value === selection.ratio)
  const summary = selection.custom ?? [ratio && label(ratio), resolution ? label(resolution) : selection.resolution].filter(Boolean).join(' · ')
  function choose(next: typeof selection) {
    onChange({ ...values, ...frameSelectionPatch(frame, next) })
  }
  return <Popup variant="frame" label={t('resolution')} disabled={disabled}
    trigger={<><IconWindowOutlineRegular size={16} />{summary}</>}>
    <div className={css.heading}>{t('resolution')}</div>
    <div className={css.grid} data-four={frame.resolutions.length % 4 === 0}>
      {frame.resolutions.map(option => <button type="button" key={option.value}
        disabled={disabled} aria-pressed={!selection.custom && selection.resolution === option.value}
        onClick={() => { choose({ ...selection, resolution: option.value }) }}>{label(option)}</button>)}
    </div>
    {frame.ratios.length > 0 && <>
      <div className={css.heading}>{t('ratio')}</div>
      <div className={css.grid} data-four="true">
        {frame.ratios.map(option => {
          const [width, height] = option.value.split(':').map(Number)
          return <button type="button" key={option.value} aria-pressed={selection.ratio === option.value}
            disabled={disabled || (!frame.ratioKey && !frame.sizes?.[selection.resolution]?.[option.value])}
            onClick={() => { choose({ resolution: selection.resolution, ratio: option.value }) }}>
            {width && height
              ? <span aria-hidden style={{ width: width >= height ? 16 : 10, height: width <= height ? 16 : 10 }} />
              : <IconWindowOutlineRegular size={16} />}
            {label(option)}
          </button>
        })}
      </div>
    </>}
  </Popup>
}

function CountPicker({ field, ui, values, disabled = false, t, onChange }: Controls & { field: ModelParamField }) {
  const max = field.max ?? 16
  const value = Number(resolveFieldValue(field, values, ui.defaults) ?? 1)
  const presets = [2, 4].filter(count => count <= max)
  const [editing, setEditing] = useState<number>()
  const initial = editing ?? value
  const custom = presets.includes(initial) ? 1 : initial
  function commit(input: HTMLInputElement, force = false) {
    const parsed = Number.parseInt(input.value, 10)
    if (Number.isFinite(parsed) && (force || input.value !== String(custom))) {
      onChange({ ...values, count: Math.min(max, Math.max(1, parsed)) })
    }
    input.value = String(custom)
  }
  return <Popup variant="count" label={t('count')} disabled={disabled} trigger={value}>
    <div>
      <input type="number" aria-label={t('count')} min={1} max={max} step={1} disabled={disabled}
        key={initial} defaultValue={custom} onFocus={event => { setEditing(value); event.currentTarget.select() }}
        onBlur={event => { commit(event.currentTarget); setEditing(undefined) }}
        onKeyDown={event => {
          event.stopPropagation()
          if (event.key === 'Enter' || event.key === 'Escape') {
            event.preventDefault()
            if (event.key === 'Enter') commit(event.currentTarget, true)
            else event.currentTarget.value = String(custom)
            closePicker(event.currentTarget)
          }
        }} />
      {!presets.includes(value) && <IconCheckOutlineRegular size={12} />}
    </div>
    {presets.map(count => <button type="button" key={count} disabled={disabled}
      onMouseDown={event => { event.preventDefault() }}
      onClick={event => {
        onChange({ ...values, count })
        closePicker(event.currentTarget)
      }}>{count}{value === count && <IconCheckOutlineRegular size={12} />}</button>)}
  </Popup>
}

const fieldNames = ['size', 'quality', 'resolution', 'ratio', 'durationSeconds', 'count', 'layerDecomposition',
  'maxImages', 'textRecognition', 'background', 'optimizePromptMode', 'outputFormat', 'watermark',
  'generateAudio', 'returnLastFrame', 'webSearch', 'cameraFixed', 'serviceTier', 'omniReferenceTaskType',
  'personGeneration', 'imageSearch', 'includeThoughts', 'thinkingLevel'] as const
const optionNames = ['low', 'medium', 'high', 'minimal', 'allow_adult', 'allow_all', 'dont_allow',
  'opaque', 'transparent', 'fast', 'standard', 'flex'] as const

function optionLabel(option: ModelParamOption, t: CanvasTranslate) {
  switch (option.value) {
    case 'auto': case 'adaptive': case '-1': return t('automatic')
    case 'reference': return t('referenceMode')
    case 'edit': return t('editMode')
    case 'extend': return t('extendMode')
    case 'default': return t('defaultOption')
    default: {
      const key = optionNames.find(name => name === option.value)
      return key ? t(key) : option.label
    }
  }
}

function durationField(field: ModelParamField, options: ReturnType<typeof durationOptions>, fallback: unknown): ModelParamField {
  if (!options || options.seconds.length > 100) return field
  const values = options.automatic ? [-1, ...options.seconds] : options.seconds
  if (values[0] === undefined) return field
  return { ...field, kind: 'select', defaultValue: field.defaultValue ?? (typeof fallback === 'number' ? fallback : values[0]),
    options: values.map(value => field.options?.find(item => item.value === String(value)) ?? { value: String(value), label: String(value) + 's' }) }
}

/** Present each model's declared parameters once, with dependent options updated in the same edit. */
export function ModelControls(props: Controls & { personGeneration?: string | undefined; referenceDuration?: boolean; referenceImages?: boolean }) {
  const { ui, values, disabled = false, t, referenceImages, onChange: change } = props
  const onChange = useCallback<Controls['onChange']>(next => {
    const options = durationOptions(ui, next, referenceImages)
    const value = next.durationSeconds ?? ui.defaults.durationSeconds
    if (options && typeof value === 'number' && !(value === -1 ? options.automatic : options.seconds.includes(value))) {
      const fallback = options.automatic ? -1 : options.seconds[0]
      if (fallback !== undefined) next = { ...next, durationSeconds: fallback }
    }
    change(next)
  }, [ui, referenceImages, change])
  const drafts = useParamDrafts(props)
  const mode = values.omniReferenceTaskType
  const layers = values.layerDecomposition === true
  const hasMaxImages = Object.hasOwn(ui.defaults, 'maxImages')
  let frame = ui.frame
  if (frame && (mode === 'edit' || mode === 'extend')) {
    frame = { ...frame, ratios: frame.ratios.filter(option => option.value === 'adaptive') }
  } else if (frame && layers) {
    frame = { resolutionKey: frame.resolutionKey, ratios: [], resolutions: [{ value: 'auto', label: t('automatic') }, ...frame.resolutions] }
  }
  function control(field: ModelParamField) {
    const key = field.key
    if (key === 'count' && field.kind === 'integer') {
      return field.max === 1 ? null : <CountPicker {...props} field={field} key={key} />
    }
    const current = key === 'durationSeconds' ? durationField(field, durationOptions(ui, values, props.referenceImages), ui.defaults[key]) : field
    const name = fieldNames.find(item => item === key)
    const translated = current.options ? { ...current, options: current.options.map(option => ({
      ...option, label: optionLabel(option, t),
    })) } : current
    const label = props.referenceDuration && name === 'durationSeconds' ? t('referenceDuration') : name ? t(name) : field.label
    const input = renderField(translated, values, ui.defaults, disabled, label, next => {
      if (key === 'omniReferenceTaskType') {
        if (next[key] === 'edit' || next[key] === 'extend') next.ratio = 'adaptive'
        if (next[key] === 'edit') next.durationSeconds = -1
      }
      if (key === 'layerDecomposition') {
        if (next[key]) {
          next.size = 'auto'
          if (hasMaxImages) next.background = 'auto'
        } else {
          if (!hasMaxImages || next.size === 'auto') delete next.size
          if (hasMaxImages) {
            next.textRecognition = false
            delete next.maxImages
          }
        }
      }
      if (key === 'background' && next[key] === 'transparent') next.outputFormat = 'png'
      onChange(next)
    }, drafts.input, key === 'personGeneration' && props.personGeneration
      ? { allowed: props.personGeneration, automatic: t('automatic') }
      : undefined)
    if (current.section !== 'basic' || current.kind !== 'select') return input
    return <div key={key} className={css.choice}>
      {key === 'durationSeconds' ? <IconClockOutlineRegular size={16} /> : <IconLayersOutlineRegular size={16} />}
      {input}<IconChevronDownOutlineRegular size={14} />
    </div>
  }

  const fields = ui.fields.filter(field => field.key !== frame?.ratioKey && field.key !== frame?.resolutionKey
    && (layers || !['maxImages', 'textRecognition'].includes(field.key) || !hasMaxImages)
    && !(layers && hasMaxImages && field.key === 'background')
    && !(values.background === 'transparent' && field.key === 'outputFormat'))
  const first = fields.filter(field => field.key === 'omniReferenceTaskType' || field.key === 'layerDecomposition')
  const rest = fields.filter(field => !first.includes(field))
  const advanced = rest.filter(field => field.section === 'advanced')
  return <>
    {drafts.notices}
    <div className={css.basic} data-param-section="basic">
      {first.map(control)}
      {frame && <FramePicker {...props} onChange={onChange} frame={frame} />}
      {rest.filter(field => field.section === 'basic').map(control)}
    </div>
    <Popup variant="advanced" label={t('advancedParams')} disabled={disabled} trigger={<IconSlidersTwoOutlineRegular size={18} />}>
      {advanced.length ? advanced.map(control) : <p>{t('noAdvanced')}</p>}
    </Popup>
  </>
}
