/** Dynamic ModelSpec parameter form shared by video_generation and image_generation inspectors. */

import { useLayoutEffect, useState } from 'react'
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
  /** Block generation until every conflicting field has a confirmed value. */
  onConflictChange?: (blocked: boolean) => void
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

interface ParamDraft {
  field: ModelParamField
  label: string
  raw: string
  before: ModelParamValue | undefined
  value: ModelParamValue | undefined
  blurred: boolean
}

/** Keep unresolved edits visible outside the advanced popover after it closes.
 * @param props - Current model values and the node update callback.
 * @returns Field renderer and conflict notices for the form or toolbar.
 */
export function useParamDrafts({ values, ui, disabled, t, onChange, onConflictChange }: ModelParamsFormProps) {
  const [drafts, setDrafts] = useState(new Map<string, ParamDraft>())
  function update(key: string, draft?: ParamDraft) {
    setDrafts(previous => {
      const next = new Map(previous)
      if (draft) next.set(key, draft)
      else next.delete(key)
      return next
    })
  }

  const conflicts = new Map<string, { draft: ParamDraft; current: ModelParamValue | undefined }>()
  for (const [key, draft] of drafts) {
    const current = resolveFieldValue(draft.field, values, ui.defaults)
    const expected = draft.value ?? draft.field.defaultValue ?? ui.defaults[key]
    if (current === expected) {
      // A local echo becomes the baseline even if the next edit restores the original value.
      if (draft.blurred) update(key)
      else if (current !== draft.before) update(key, { ...draft, before: current })
    } else if (current !== draft.before || draft.blurred) conflicts.set(key, { draft, current })
  }
  const blocked = conflicts.size > 0
  useLayoutEffect(() => {
    if (!blocked || !onConflictChange) return
    onConflictChange(true)
    return () => { onConflictChange(false) }
  }, [blocked, onConflictChange])

  function input(field: ModelParamField, label: string, current: string) {
    const key = field.key
    const draft = drafts.get(key)
    const numeric = field.kind !== 'text'
    return <input type={numeric ? 'number' : 'text'} disabled={disabled} value={draft?.raw ?? current}
      min={field.min} max={field.max} step={numeric ? field.step ?? (field.kind === 'integer' ? 1 : 'any') : undefined}
      onChange={event => {
        const raw = event.currentTarget.value
        const parsed = event.currentTarget.valueAsNumber
        const value = !numeric ? raw : !Number.isFinite(parsed) ? undefined : field.kind === 'integer' ? Math.trunc(parsed) : parsed
        const before = resolveFieldValue(field, values, ui.defaults)
        update(key, { field, label, before, raw, value, blurred: false })
        onChange(updateParam(values, key, value))
      }}
      onBlur={() => {
        if (draft) update(key, conflicts.has(key) ? { ...draft, blurred: true } : undefined)
      }} />
  }

  const notices = Array.from(conflicts, ([key, { draft, current }]) => (
    <div key={key} className={css.promptConflict} role="status">
      <span>{draft.label} · {t('newerParam')}</span>
      <q title={String(current ?? '')}>{String(current ?? '')}</q>
      <button type="button" disabled={disabled} onClick={() => {
        onChange(updateParam(values, key, draft.value))
      }}>{t('keepPrompt')} ({draft.raw})</button>
      <button type="button" disabled={disabled} onClick={() => { update(key) }}>{t('viewPrompt')}</button>
    </div>
  ))
  return { input, notices }
}

/** Render a typed field for the preview or the generation toolbar. */
export function renderField(
  field: ModelParamField,
  values: Readonly<GenerationNodeParams>,
  defaults: Readonly<Record<string, ModelParamValue>>,
  disabled: boolean,
  label: string,
  onChange: (nextValues: GenerationNodeParams) => void,
  input: ReturnType<typeof useParamDrafts>['input'],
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
          {input(field, label, current)}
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
export function ModelParamsForm(props: ModelParamsFormProps) {
  const { ui, values, disabled = false, t, formatLabel = field => field.label, onChange } = props
  const { input, notices } = useParamDrafts(props)
  const effectiveFields = resolveEffectiveParamFields(ui)
  const basicFields = effectiveFields.filter(field => field.section === 'basic')
  const advancedFields = effectiveFields.filter(field => field.section === 'advanced')
  if (!basicFields.length && !advancedFields.length) return null

  return (
    <div className={css.paramsForm} data-testid="model-params-form">
      {notices}
      {basicFields.length > 0 && (
        <div className={css.paramSection} data-param-section="basic">
          {basicFields.map(field => renderField(field, values, ui.defaults, disabled, formatLabel(field), onChange, input))}
        </div>
      )}
      {advancedFields.length > 0 && (
        <details className={css.advancedParams} data-param-section="advanced">
          <summary>{t('advancedParams')}</summary>
          <div className={css.paramSection}>
            {advancedFields.map(field => renderField(field, values, ui.defaults, disabled, formatLabel(field), onChange, input))}
          </div>
        </details>
      )}
    </div>
  )
}
