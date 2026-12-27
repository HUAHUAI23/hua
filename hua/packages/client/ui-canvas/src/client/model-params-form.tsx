/** Dynamic ModelSpec parameter form shared by video_generation and image_generation inspectors. */

import { useState } from 'react'
import type { CanvasNode } from '@hua/contracts'
import type { ModelParamField, ModelParamValue, ModelParamsUi } from '../types.ts'
import type { CanvasTranslate } from './node-registry.ts'
import { parseSelectOptionValue, resolveEffectiveParamFields, resolveFieldValue } from './model-params.ts'
import css from './surface.module.css'

/** Persisted parameter record shape shared by generation nodes. */
export type GenerationNodeParams = Extract<CanvasNode['data'], { nodeType: 'video_generation' }>['params']

/** Props for rendering a ModelSpec-driven dynamic parameter form. */
export interface ModelParamsFormProps {
  ui: ModelParamsUi
  values: Readonly<GenerationNodeParams>
  disabled?: boolean
  t: CanvasTranslate
  formatLabel?: (field: ModelParamField) => string
  onChange: (nextValues: GenerationNodeParams) => void
}

function updateParam(
  values: Readonly<GenerationNodeParams>,
  key: string,
  nextValue: ModelParamValue | undefined,
): GenerationNodeParams {
  if (nextValue === undefined) {
    return Object.fromEntries(Object.entries(values).filter(([entryKey]) => entryKey !== key))
  }
  return { ...values, [key]: nextValue }
}

// A mirror update can replace the controlled value between keystrokes.
function ParamInput({ field, values, disabled, onChange, current }: Pick<ModelParamsFormProps, 'values' | 'disabled' | 'onChange'> & {
  field: ModelParamField
  current: string
}) {
  const [draft, setDraft] = useState<string>()
  const numeric = field.kind !== 'text'
  return <input type={numeric ? 'number' : 'text'} disabled={disabled} value={draft ?? current}
    min={field.min} max={field.max} step={numeric ? field.step ?? (field.kind === 'integer' ? 1 : 'any') : undefined}
    onFocus={event => { setDraft(event.currentTarget.value) }}
    onChange={event => {
      const raw = event.currentTarget.value
      if (draft !== undefined) setDraft(raw)
      if (!numeric) onChange(updateParam(values, field.key, raw))
      else if (!raw.trim()) onChange(updateParam(values, field.key, undefined))
      else {
        const parsed = Number(raw)
        if (Number.isFinite(parsed)) onChange(updateParam(values, field.key, field.kind === 'integer' ? Math.trunc(parsed) : parsed))
      }
    }}
    onBlur={() => { setDraft(undefined) }} />
}

/** Render a typed field for the preview or the generation toolbar. */
export function renderField(
  field: ModelParamField,
  values: Readonly<GenerationNodeParams>,
  defaults: Readonly<Record<string, ModelParamValue>>,
  disabled: boolean,
  label: string,
  onChange: (nextValues: GenerationNodeParams) => void,
  selection?: { allowed: string; automatic: string },
) {
  const resolved = resolveFieldValue(field, values, defaults)

  switch (field.kind) {
    case 'select': {
      const options = field.options ?? []
      const current = resolved !== undefined ? String(resolved) : ''
      const optionalField = field.defaultValue === undefined && !Object.hasOwn(defaults, field.key)
      return (
        <label key={field.key} className={css.paramField} data-param-key={field.key} data-param-kind="select">
          <span>{label}</span>
          <select
            disabled={disabled}
            value={current}
            onChange={event => {
              const raw = event.target.value
              if (!raw && optionalField) {
                onChange(updateParam(values, field.key, undefined))
                return
              }
              onChange(updateParam(values, field.key, parseSelectOptionValue(field, raw, defaults)))
            }}
          >
            {(current === '' || selection) && <option value="">{selection?.automatic}</option>}
            {options.map(option => (
              <option key={option.value} value={option.value} disabled={selection && selection.allowed !== option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )
    }

    case 'text':
    case 'number':
    case 'integer': {
      const current = field.kind === 'text'
        ? typeof resolved === 'string' ? resolved : ''
        : typeof resolved === 'number' && Number.isFinite(resolved) ? String(resolved) : ''
      return (
        <label key={field.key} className={css.paramField} data-param-key={field.key} data-param-kind={field.kind}>
          <span>{label}</span>
          <ParamInput field={field} values={values} disabled={disabled} current={current} onChange={onChange} />
        </label>
      )
    }

    case 'slider': {
      const min = field.min ?? 0
      const max = field.max ?? 100
      const step = field.step ?? 1
      const current = typeof resolved === 'number' && Number.isFinite(resolved) ? resolved : min
      return (
        <label key={field.key} className={css.paramField} data-param-key={field.key} data-param-kind="slider">
          <span className={css.sliderHeader}>
            <span>{label}</span>
            <output data-testid={`param-slider-value-${field.key}`}>{current}</output>
          </span>
          <input
            type="range"
            disabled={disabled}
            min={min}
            max={max}
            step={step}
            value={current}
            onChange={event => {
              const parsed = Number(event.target.value)
              if (Number.isFinite(parsed)) {
                onChange(updateParam(values, field.key, parsed))
              }
            }}
          />
        </label>
      )
    }

    case 'boolean': {
      const checked = Boolean(resolved)
      return (
        <label key={field.key} className={css.checkboxField} data-param-key={field.key} data-param-kind="boolean">
          <input
            type="checkbox"
            disabled={disabled}
            checked={checked}
            onChange={event => {
              onChange(updateParam(values, field.key, event.target.checked))
            }}
          />
          <span>{label}</span>
        </label>
      )
    }
  }
}

/**
 * Render basic and collapsible advanced parameter controls automatically from ModelSpec UI metadata.
 * @param props - ModelParamsFormProps.
 * @returns Dynamic parameter form sections, or null when the model declares no fields.
 */
export function ModelParamsForm({
  ui,
  values,
  disabled = false,
  t,
  formatLabel = field => field.label,
  onChange,
}: ModelParamsFormProps) {
  const effectiveFields = resolveEffectiveParamFields(ui)
  const basicFields = effectiveFields.filter(field => field.section === 'basic')
  const advancedFields = effectiveFields.filter(field => field.section === 'advanced')
  if (!basicFields.length && !advancedFields.length) return null

  return (
    <div className={css.paramsForm} data-testid="model-params-form">
      {basicFields.length > 0 && (
        <div className={css.paramSection} data-param-section="basic">
          {basicFields.map(field => renderField(field, values, ui.defaults, disabled, formatLabel(field), onChange))}
        </div>
      )}
      {advancedFields.length > 0 && (
        <details className={css.advancedParams} data-param-section="advanced">
          <summary>{t('advancedParams')}</summary>
          <div className={css.paramSection}>
            {advancedFields.map(field => renderField(field, values, ui.defaults, disabled, formatLabel(field), onChange))}
          </div>
        </details>
      )}
    </div>
  )
}
