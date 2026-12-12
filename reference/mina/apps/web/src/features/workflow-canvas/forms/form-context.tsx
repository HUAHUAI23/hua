import { SelectField as UiSelectField } from '@mina/ui/components/select-field'
import { createFormHook, createFormHookContexts, type AppFieldExtendedReactFormApi } from '@tanstack/react-form'
import type { FormAsyncValidateOrFn, FormValidateOrFn } from '@tanstack/react-form'
import type { ReactNode, Ref } from 'react'
import { cn } from '@mina/ui/lib/utils'
import { Input } from '@mina/ui/components/input'
import { Slider } from '@mina/ui/components/slider'
import { Switch } from '@mina/ui/components/switch'
import type { NodeTaskFormValue } from './model-form-utils'
import type { NodeTaskFormValidator } from './validation'
import { PromptField, type PromptFieldActions } from './shared/PromptField'
import { useMessages } from '../../../app/i18n-provider'

const {
  fieldContext,
  formContext,
  useFieldContext,
  useFormContext,
} = createFormHookContexts()

function FormShell({ children }: { children: ReactNode }) {
  return <>{children}</>
}

const fieldClassName = 'grid gap-1.5'
const fieldLabelClassName = 'text-micro font-medium text-muted-foreground'
const advancedFieldRowClassName = 'flex min-h-9 min-w-0 items-center justify-between gap-3'
const advancedFieldLabelClassName = 'min-w-0 flex-1 text-xs font-medium leading-5 text-foreground-secondary'
const fieldControlClassName = 'h-10 rounded-md border-0 bg-surface-container px-3 text-sm font-medium text-foreground ring-1 ring-border focus-visible:border-transparent focus-visible:ring-1 focus-visible:bg-background aria-invalid:ring-destructive/40 [&>svg]:hidden'
const advancedNumberClassName = 'h-9 w-[min(10rem,48%)] flex-none rounded-md border border-border bg-background px-2.5 text-right text-sm font-medium text-foreground shadow-none placeholder:text-muted-foreground/70 focus-visible:border-transparent focus-visible:ring-1 focus-visible:ring-(--ring-soft) aria-invalid:ring-destructive/40 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [appearance:textfield]'
const fieldErrorClassName = 'text-xs not-italic text-destructive'
const toolbarFieldFrameClassName = 'group flex min-w-0 items-center'
const toolbarFieldLabelClassName = 'sr-only'
const toolbarNumberClassName = 'h-9 w-14 rounded-md border-0 bg-surface-container hover:bg-accent px-2 text-center text-caption font-medium text-foreground transition-colors shadow-none focus-visible:border-transparent focus-visible:ring-0 focus-visible:bg-accent [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [appearance:textfield]'
const switchFieldClassName = 'flex min-h-9 w-full min-w-0 items-center justify-between gap-4 rounded-sm transition-colors hover:bg-muted/70'
const fieldSelectClassName = 'w-[min(10rem,48%)] flex-none data-[size=default]:h-9 rounded-md border border-border bg-background px-2.5 text-sm font-medium text-foreground shadow-none focus-visible:border-transparent focus-visible:ring-1 focus-visible:ring-(--ring-soft)'
const toolbarSelectClassName = 'w-fit flex-none data-[size=default]:h-9 min-w-16 rounded-md border-0 bg-surface-container hover:bg-surface-container-high px-3 text-caption font-medium text-foreground transition-colors shadow-none focus-visible:border-transparent focus-visible:ring-0 focus-visible:bg-accent'
const sliderClassName = '[&_[data-slot=slider-track]]:h-1.5 [&_[data-slot=slider-track]]:bg-surface-container-high [&_[data-slot=slider-range]]:bg-foreground-secondary [&_[data-slot=slider-thumb]]:size-4 [&_[data-slot=slider-thumb]]:border-0 [&_[data-slot=slider-thumb]]:bg-surface-container-lowest [&_[data-slot=slider-thumb]]:shadow-sm [&_[data-slot=slider-thumb]]:ring-1 [&_[data-slot=slider-thumb]]:ring-input'

interface SelectOption {
  label: string
  value: string
}

export interface TextFieldProps {
  actionsRef?: Ref<PromptFieldActions> | undefined
  ariaLabel?: string
  fillHeight?: boolean | undefined
  inputClassName?: string | undefined
  label?: string
  multiline?: boolean
  placeholder?: string
  textareaClassName?: string | undefined
}

function TextField({ actionsRef, ariaLabel, fillHeight, inputClassName, label, multiline = false, placeholder, textareaClassName }: TextFieldProps) {
  const field = useFieldContext<string>()
  const error = getFieldErrorMessage(field.state.meta)

  if (multiline) {
    return (
      <PromptField
        actionsRef={actionsRef}
        error={error}
        fillHeight={fillHeight}
        label={label}
        onBlur={field.handleBlur}
        onChange={field.handleChange}
        placeholder={placeholder}
        textareaClassName={textareaClassName}
        value={field.state.value ?? ''}
      />
    )
  }

  return (
    <label className={fieldClassName}>
      {label ? <span className={fieldLabelClassName}>{label}</span> : null}
      <Input
        aria-invalid={error ? true : undefined}
        aria-label={ariaLabel ?? label}
        className={cn(fieldControlClassName, inputClassName)}
        onBlur={field.handleBlur}
        onChange={(event) => field.handleChange(event.target.value)}
        placeholder={placeholder}
        type="text"
        value={field.state.value ?? ''}
      />
      {error ? <em className={fieldErrorClassName}>{error}</em> : null}
    </label>
  )
}

export interface SelectFieldProps {
  ariaLabel?: string
  label?: string
  options: SelectOption[]
  valueKind?: 'number' | 'string'
}

function SelectField({ ariaLabel, label, options, valueKind = 'string' }: SelectFieldProps) {
  const field = useFieldContext<unknown>()
  const error = getFieldErrorMessage(field.state.meta)
  const value = valueToString(field.state.value)

  const select = (
    <UiSelectField
      aria-invalid={error ? true : undefined}
      aria-label={ariaLabel ?? label}
      className={label ? fieldSelectClassName : toolbarSelectClassName}
      onBlur={field.handleBlur}
      onValueChange={(nextValue) => field.handleChange(parseSelectValue(nextValue, valueKind))}
      value={String(value)}
      options={[...options.map((option) => ({ value: String(option.value), label: option.label }))]}
    />
  )

  if (!label) {
    return (
      <div className={toolbarFieldFrameClassName}>
        {ariaLabel ? <span className={toolbarFieldLabelClassName}>{ariaLabel}</span> : null}
        {select}
      </div>
    )
  }

  return <div className="grid gap-1">
    <label className={advancedFieldRowClassName}>
      <span className={advancedFieldLabelClassName}>{label}</span>
      {select}
    </label>
    {error ? <em className={fieldErrorClassName}>{error}</em> : null}
  </div>
}

export interface NumberFieldProps {
  ariaLabel?: string
  label?: string
  max?: number
  min?: number
  step?: number
}

function NumberField({ ariaLabel, label, max, min, step }: NumberFieldProps) {
  const field = useFieldContext<unknown>()
  const m = useMessages()
  const error = getFieldErrorMessage(field.state.meta)
  const input = (
    <Input
      aria-invalid={error ? true : undefined}
      aria-label={ariaLabel ?? label}
      className={label ? advancedNumberClassName : toolbarNumberClassName}
      max={max}
      min={min}
      onBlur={field.handleBlur}
      onChange={(event) => {
        const raw = event.target.value
        field.handleChange(raw === '' ? undefined : Number(raw))
      }}
      placeholder={label ? m.workflow_canvas_option_default() : undefined}
      step={step}
      type="number"
      value={valueToString(field.state.value)}
    />
  )

  if (!label) {
    return (
      <label className={toolbarFieldFrameClassName}>
        {ariaLabel ? <span className={toolbarFieldLabelClassName}>{ariaLabel}</span> : null}
        {input}
      </label>
    )
  }

  return <div className="grid gap-1">
    <label className={advancedFieldRowClassName}>
      <span className={advancedFieldLabelClassName}>{label}</span>
      {input}
    </label>
    {error ? <em className={fieldErrorClassName}>{error}</em> : null}
  </div>
}

export interface SliderFieldProps {
  label: string
  max: number
  min: number
  step?: number
}

function SliderField({ label, max, min, step }: SliderFieldProps) {
  const field = useFieldContext<unknown>()
  const value = typeof field.state.value === 'number' ? field.state.value : min
  const error = getFieldErrorMessage(field.state.meta)

  return (
    <label className={fieldClassName}>
      <span className={fieldLabelClassName}>{label}</span>
      <Slider
        aria-invalid={error ? true : undefined}
        className={sliderClassName}
        max={max}
        min={min}
        onBlur={field.handleBlur}
        onValueChange={([nextValue]) => {
          if (typeof nextValue === 'number') {
            field.handleChange(nextValue)
          }
        }}
        value={[value]}
        {...(step === undefined ? {} : { step })}
      />
      {error ? <em className={fieldErrorClassName}>{error}</em> : null}
    </label>
  )
}

export interface SwitchFieldProps {
  label: string
}

function SwitchField({ label }: SwitchFieldProps) {
  const field = useFieldContext<unknown>()
  const error = getFieldErrorMessage(field.state.meta)

  return (
    <div>
      <label className={switchFieldClassName}>
        <span className="min-w-0 text-xs font-medium leading-5 text-foreground">{label}</span>
        <Switch
          checked={Boolean(field.state.value)}
          className="shrink-0"
          size="sm"
          onBlur={field.handleBlur}
          onCheckedChange={field.handleChange}
        />
      </label>
      {error ? <em className="mt-1 block text-xs font-medium not-italic text-destructive">{error}</em> : null}
    </div>
  )
}

export interface SubmitButtonProps {
  children: ReactNode
}

function SubmitButton({ children }: SubmitButtonProps) {
  const form = useFormContext()
  return (
    <form.Subscribe selector={(state) => ({ canSubmit: state.canSubmit, isSubmitting: state.isSubmitting })}>
      {({ canSubmit, isSubmitting }) => (
        <button disabled={!canSubmit || isSubmitting} type="submit">
          {children}
        </button>
      )}
    </form.Subscribe>
  )
}

export const {
  useAppForm: useNodeTaskAppForm,
  withForm: withNodeTaskForm,
  withFieldGroup: withNodeTaskFieldGroup,
} = createFormHook({
  fieldComponents: {
    NumberField,
    SelectField,
    SliderField,
    SwitchField,
    TextField,
  },
  fieldContext,
  formComponents: {
    FormShell,
    SubmitButton,
  },
  formContext,
})

type NodeTaskFieldComponents = {
  NumberField: typeof NumberField
  SelectField: typeof SelectField
  SliderField: typeof SliderField
  SwitchField: typeof SwitchField
  TextField: typeof TextField
}

type NodeTaskFormComponents = {
  FormShell: typeof FormShell
  SubmitButton: typeof SubmitButton
}

export type NodeTaskFormApi = AppFieldExtendedReactFormApi<
  NodeTaskFormValue,
  FormValidateOrFn<NodeTaskFormValue> | undefined,
  NodeTaskFormValidator,
  FormAsyncValidateOrFn<NodeTaskFormValue> | undefined,
  FormValidateOrFn<NodeTaskFormValue> | undefined,
  FormAsyncValidateOrFn<NodeTaskFormValue> | undefined,
  NodeTaskFormValidator,
  FormAsyncValidateOrFn<NodeTaskFormValue> | undefined,
  FormValidateOrFn<NodeTaskFormValue> | undefined,
  FormAsyncValidateOrFn<NodeTaskFormValue> | undefined,
  FormAsyncValidateOrFn<NodeTaskFormValue> | undefined,
  unknown,
  NodeTaskFieldComponents,
  NodeTaskFormComponents
>

const valueToString = (value: unknown): string =>
  value === undefined || value === null ? '' : String(value)

const parseSelectValue = (value: string, valueKind: 'number' | 'string'): number | string | undefined => {
  if (value === '') {
    return undefined
  }
  return valueKind === 'number' ? Number(value) : value
}

export const getFieldErrorMessage = (meta: { errors: unknown[] }): string | undefined => {
  const [error] = meta.errors
  if (!error) {
    return undefined
  }
  if (typeof error === 'string') {
    return error
  }
  if (typeof error === 'object' && error && 'message' in error) {
    return String(error.message)
  }
  return String(error)
}
