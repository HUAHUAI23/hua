import { useEffect, useMemo, useState } from 'react'
import type {
  AdminPricingModel,
  AdminPricingRule,
  CreateAdminPricingRuleInput,
  UpdateAdminPricingRuleInput,
} from '@mina/contracts/modules/admin'
import type { PricingSubjectKind } from '@mina/contracts/modules/pricing'
import type { BillingMetric } from '@mina/contracts/modules/tasks'
import { Check, ChevronDown } from 'lucide-react'
import type { MinaLocale } from '@mina/i18n'

import { Button } from '@mina/ui/components/button'
import { Command, CommandInput, CommandItem, CommandList } from '@mina/ui/components/command'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@mina/ui/components/select'
import { cn } from '@mina/ui/lib/utils'

import { DateTimeField } from '../../../components/form/DateTimeField'
import { NumberStepper } from '../../../components/form/NumberStepper'
import type { WebMessages } from '../../../lib/i18n-messages'
import {
  fromLocalInputValue,
  modelIdentity,
  priceEcho,
  pricingKindLabel,
  pricingKinds,
  pricingMetricLabel,
  pricingMetrics,
  LLM_TOKEN_TIERS,
  tierValueLabel,
  toLocalInputValue,
} from '../domain/admin-pricing-domain'

/**
 * `edit` keeps the rule's identity and changes only its money; `create` and
 * `duplicate` both open the full form. A duplicate arrives prefilled from the
 * rule it was copied from, which is how a second tier of the same model gets
 * priced without retyping the identity.
 */
export type AdminPricingDialogMode = 'create' | 'duplicate' | 'edit'

export interface AdminPricingDialogSeed {
  mode: AdminPricingDialogMode
  model?: AdminPricingModel | undefined
  rule?: AdminPricingRule | undefined
}

interface AdminPricingRuleDialogProps {
  errorMessage?: string | undefined
  isPending: boolean
  locale: MinaLocale
  m: WebMessages
  models: readonly AdminPricingModel[]
  onClose(): void
  onCreate(input: CreateAdminPricingRuleInput): void
  onUpdate(ruleId: string, input: UpdateAdminPricingRuleInput): void
  seed: AdminPricingDialogSeed | undefined
}

const NO_TIER = '__none__'

const defaultMetricFor = (kind: PricingSubjectKind): BillingMetric => {
  switch (kind) {
    case 'video_generation':
      return 'duration_second'
    case 'ai_chat':
      return 'token'
    default:
      return 'image'
  }
}

interface FormState {
  activeFrom: string
  activeTo: string
  billingMetric: BillingMetric
  /** True once the operator chooses "a model id not listed". */
  custom: boolean
  customModel: string
  customProvider: string
  model: string
  priority: number
  provider: string
  taskKind: PricingSubjectKind
  tier: string
  unitPrice: string
}

/**
 * The tier a new rule starts on: a media model's first tier, but for language-model tokens the
 * single price for input and output alike, which is all most deployments need.
 */
const firstTier = (model: AdminPricingModel | undefined): string =>
  model?.taskKind === 'ai_chat' ? NO_TIER : model?.pricingKeys[0] ?? NO_TIER

const seedForm = (seed: AdminPricingDialogSeed): FormState => {
  const source = seed.rule
  if (source) {
    return {
      activeFrom: seed.mode === 'duplicate' ? '' : toLocalInputValue(source.activeFrom),
      activeTo: toLocalInputValue(source.activeTo),
      billingMetric: source.billingMetric,
      custom: false,
      customModel: '',
      customProvider: '',
      model: source.model,
      priority: source.priority,
      provider: source.provider,
      taskKind: source.taskKind,
      tier: source.pricingKey ?? NO_TIER,
      unitPrice: String(source.unitPrice),
    }
  }
  const model = seed.model
  return {
    activeFrom: '',
    activeTo: '',
    billingMetric: model?.billingMetric ?? 'image',
    custom: false,
    customModel: '',
    customProvider: '',
    model: model?.model ?? '',
    priority: 10,
    provider: model?.provider ?? '',
    taskKind: model?.taskKind ?? 'image_generation',
    tier: firstTier(model),
    unitPrice: '',
  }
}

export function AdminPricingRuleDialog({
  errorMessage,
  isPending,
  locale,
  m,
  models,
  onClose,
  onCreate,
  onUpdate,
  seed,
}: AdminPricingRuleDialogProps) {
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open={Boolean(seed)}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        {seed ? (
          <PricingForm
            {...(errorMessage ? { errorMessage } : {})}
            isPending={isPending}
            locale={locale}
            m={m}
            models={models}
            onClose={onClose}
            onCreate={onCreate}
            onUpdate={onUpdate}
            seed={seed}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function PricingForm({
  errorMessage,
  isPending,
  locale,
  m,
  models,
  onClose,
  onCreate,
  onUpdate,
  seed,
}: Required<Pick<AdminPricingRuleDialogProps, 'isPending' | 'locale' | 'm' | 'models' | 'onClose' | 'onCreate' | 'onUpdate'>> & {
  errorMessage?: string
  seed: AdminPricingDialogSeed
}) {
  const [form, setForm] = useState<FormState>(() => seedForm(seed))
  const [localError, setLocalError] = useState<string | undefined>(undefined)
  const isEdit = seed.mode === 'edit'
  const identityLocked = isEdit

  useEffect(() => {
    setForm(seedForm(seed))
    setLocalError(undefined)
  }, [seed])

  const kindModels = useMemo(
    () => models.filter((model) => model.taskKind === form.taskKind),
    [form.taskKind, models],
  )
  const selected = kindModels.find(
    (model) => model.model === form.model && model.provider === form.provider,
  )
  const isCustomModel = form.custom && !identityLocked
  // Tiers come from the model; a model typed in by hand still gets the token tiers of its class.
  // A rule copied from one whose tier is no longer listed keeps it, so the choice stays visible.
  const listedTiers = isCustomModel ? form.taskKind === 'ai_chat' ? [...LLM_TOKEN_TIERS] : [] : selected?.pricingKeys ?? []
  const tiers = (form.tier && form.tier !== NO_TIER && !listedTiers.includes(form.tier) ? [...listedTiers, form.tier] : listedTiers).filter(Boolean)
  const unitPrice = Number(form.unitPrice)
  const hasPrice = form.unitPrice.trim().length > 0 && Number.isFinite(unitPrice) && unitPrice >= 0

  const patch = (next: Partial<FormState>) => setForm((current) => ({ ...current, ...next }))

  const chooseKind = (taskKind: PricingSubjectKind) => {
    // The model list, its tiers and its metric all belong to the class, so
    // switching class clears the choice instead of carrying over a model the
    // new class does not have.
    patch({
      billingMetric: defaultMetricFor(taskKind),
      custom: false,
      customModel: '',
      customProvider: '',
      model: '',
      provider: '',
      taskKind,
      tier: NO_TIER,
    })
  }

  const chooseModel = (model: AdminPricingModel) => {
    patch({
      billingMetric: model.billingMetric,
      custom: false,
      customModel: '',
      customProvider: '',
      model: model.model,
      provider: model.provider,
      tier: firstTier(model),
    })
  }

  const resolvedTier = form.tier === NO_TIER ? '' : form.tier

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const model = isCustomModel ? form.customModel.trim() : form.model
    const provider = isCustomModel ? form.customProvider.trim() : form.provider

    if (!identityLocked && (!model || !provider)) {
      setLocalError(m.admin_pricing_model_required())
      return
    }
    if (!hasPrice) {
      setLocalError(m.admin_pricing_price_required())
      return
    }
    setLocalError(undefined)

    const window = {
      ...(form.activeFrom ? { activeFrom: fromLocalInputValue(form.activeFrom) } : {}),
      ...(form.activeTo ? { activeTo: fromLocalInputValue(form.activeTo) } : {}),
    }

    if (isEdit && seed.rule) {
      onUpdate(seed.rule.id, {
        ...window,
        currency: seed.rule.currency,
        priority: form.priority,
        unitPrice,
      } as UpdateAdminPricingRuleInput)
      return
    }

    onCreate({
      ...window,
      billingMetric: form.billingMetric,
      currency: 'credit',
      model,
      ...(resolvedTier ? { pricingKey: resolvedTier } : {}),
      priority: form.priority,
      provider,
      taskKind: form.taskKind,
      unitPrice,
    } as CreateAdminPricingRuleInput)
  }

  return (
    <form className="grid gap-4" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>
          {isEdit ? m.admin_pricing_dialog_edit_title() : m.admin_pricing_dialog_create_title()}
        </DialogTitle>
        <DialogDescription>
          {isEdit
            ? m.admin_pricing_dialog_edit_description()
            : m.admin_pricing_dialog_create_description()}
        </DialogDescription>
      </DialogHeader>

      {identityLocked ? (
        <IdentitySummary form={form} m={m} tier={resolvedTier} />
      ) : (
        <>
          <Field label={m.admin_pricing_field_kind()}>
            <div className="flex items-center gap-0.5 rounded-md bg-muted p-0.5">
              {pricingKinds.map((kind) => (
                <button
                  className={cn(
                    'inline-flex h-7 flex-1 items-center justify-center whitespace-nowrap rounded-md px-3 text-sm transition-colors',
                    kind === form.taskKind
                      ? 'bg-background font-medium text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                  key={kind}
                  onClick={() => chooseKind(kind)}
                  type="button"
                >
                  {pricingKindLabel(kind, m)}
                </button>
              ))}
            </div>
          </Field>

          <Field label={m.admin_pricing_field_model()}>
            <ModelPicker
              isCustom={isCustomModel}
              m={m}
              models={kindModels}
              onChooseCustom={() => patch({ custom: true, model: '', provider: '', tier: NO_TIER })}
              onChooseModel={chooseModel}
              selected={selected}
            />
            {isCustomModel ? (
              <div className="grid grid-cols-2 gap-2">
                <Input
                  className="h-8 rounded-md font-mono text-sm"
                  onChange={(event) => patch({ customProvider: event.target.value })}
                  placeholder={m.admin_pricing_field_provider()}
                  value={form.customProvider}
                />
                <Input
                  className="h-8 rounded-md font-mono text-sm"
                  onChange={(event) => patch({ customModel: event.target.value })}
                  placeholder={m.admin_pricing_field_model_custom_placeholder()}
                  value={form.customModel}
                />
              </div>
            ) : null}
          </Field>

          <Field hint={form.taskKind === 'ai_chat' ? m.admin_pricing_field_tier_tokens_hint() : m.admin_pricing_field_tier_hint()} label={m.admin_pricing_field_tier()}>
            <Select onValueChange={(value) => patch({ tier: value })} value={form.tier}>
              <SelectTrigger aria-label={m.admin_pricing_field_tier()} className="h-8 w-full rounded-md border-transparent bg-muted text-sm hover:bg-accent">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="w-[var(--radix-select-trigger-width)] p-1" position="popper">
                <SelectItem className="h-8 px-2 text-sm focus:bg-accent" value={NO_TIER}>
                  {form.taskKind === 'ai_chat' ? m.admin_pricing_tier_tokens_both() : m.admin_pricing_field_tier_all()}
                </SelectItem>
                {tiers.map((tier) => (
                  <SelectItem className="h-8 px-2 text-sm focus:bg-accent" key={tier} value={tier}>
                    {tierValueLabel(tier, m, form.taskKind)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field hint={m.admin_pricing_field_metric_hint()} label={m.admin_pricing_field_metric()}>
            {selected && !isCustomModel ? (
              <p className="m-0 flex h-8 items-center rounded-md bg-muted px-2 text-sm text-foreground-secondary">
                {pricingMetricLabel(form.billingMetric, m)}
              </p>
            ) : (
              <Select
                onValueChange={(value) => patch({ billingMetric: value as BillingMetric })}
                value={form.billingMetric}
              >
                <SelectTrigger className="h-8 w-full rounded-md border-transparent bg-muted text-sm hover:bg-accent">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="w-[var(--radix-select-trigger-width)] p-1" position="popper">
                  {pricingMetrics.map((metric) => (
                    <SelectItem className="h-8 px-2 text-sm focus:bg-accent" key={metric} value={metric}>
                      {pricingMetricLabel(metric, m)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        </>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={m.admin_pricing_field_price()}>
          {/* The unit sits inside the field, so the number and what it counts read as one value. */}
          <div className="relative">
            <Input
              aria-label={m.admin_pricing_field_price()}
              autoFocus
              className="h-8 rounded-md pr-12 text-sm tabular-nums"
              inputMode="decimal"
              onChange={(event) => patch({ unitPrice: event.target.value })}
              placeholder="0"
              value={form.unitPrice}
            />
            <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs text-muted-foreground">
              {m.admin_pricing_field_price_unit()}
            </span>
          </div>
        </Field>
        <Field hint={m.admin_pricing_field_priority_hint()} label={m.admin_pricing_field_priority()}>
          <NumberStepper
            ariaLabel={m.admin_pricing_field_priority()}
            max={1000}
            min={0}
            onChange={(value) => patch({ priority: value ?? 0 })}
            step={10}
            value={form.priority}
          />
        </Field>
      </div>

      {/* The price alone is hard to sanity-check; the echo says what it buys. */}
      {hasPrice ? (
        <p className="m-0 rounded-md bg-muted px-3 py-2 text-caption text-foreground-secondary">
          {priceEcho({ billingMetric: form.billingMetric, locale, m, unitPrice })}
        </p>
      ) : null}

      {/* Empty is the common case and reads as "now" / "no end" in the field itself. */}
      <Field label={m.admin_pricing_field_window()}>
        <div className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <DateTimeField
            ariaLabel={m.admin_pricing_field_start_at()}
            emptyLabel={m.admin_pricing_field_start_now()}
            onChange={(value) => patch({ activeFrom: value })}
            value={form.activeFrom}
          />
          <span aria-hidden="true" className="hidden text-xs text-muted-foreground sm:block">→</span>
          <DateTimeField
            ariaLabel={m.admin_pricing_field_end_at()}
            emptyLabel={m.admin_pricing_field_no_end()}
            onChange={(value) => patch({ activeTo: value })}
            value={form.activeTo}
          />
        </div>
      </Field>

      {localError ?? errorMessage ? (
        <p className="m-0 rounded-md bg-destructive/10 px-3 py-2 text-caption text-destructive">
          {localError ?? errorMessage}
        </p>
      ) : null}

      <DialogFooter>
        <Button onClick={onClose} type="button" variant="outline">
          {m.admin_dialog_cancel()}
        </Button>
        <Button disabled={isPending} type="submit">
          {isEdit ? m.admin_pricing_dialog_submit_edit() : m.admin_pricing_dialog_submit_create()}
        </Button>
      </DialogFooter>
    </form>
  )
}

function Field({
  children,
  hint,
  label,
}: {
  children: React.ReactNode
  hint?: string
  label: string
}) {
  return (
    <div className="grid content-start gap-2">
      <span className="text-xs font-normal text-foreground-secondary">{label}</span>
      {children}
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </div>
  )
}

/** The rule's identity, shown rather than edited: changing it re-targets the rule. */
function IdentitySummary({
  form,
  m,
  tier,
}: {
  form: FormState
  m: WebMessages
  tier: string
}) {
  return (
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-md bg-muted px-3 py-2.5">
      <SummaryRow label={m.admin_pricing_field_kind()} value={pricingKindLabel(form.taskKind, m)} />
      <SummaryRow label={m.admin_pricing_field_model()} mono value={`${form.provider}/${form.model}`} />
      <SummaryRow label={m.admin_pricing_field_tier()} value={tierValueLabel(tier || undefined, m, form.taskKind)} />
      <SummaryRow
        label={m.admin_pricing_field_metric()}
        value={pricingMetricLabel(form.billingMetric, m)}
      />
    </dl>
  )
}

function SummaryRow({ label, mono, value }: { label: string; mono?: boolean; value: string }) {
  return (
    <>
      <dt className="m-0 whitespace-nowrap text-xs leading-5 text-muted-foreground">{label}</dt>
      <dd className={cn('m-0 min-w-0 truncate text-right text-caption leading-5 text-foreground', mono && 'font-mono text-xs')} title={value}>
        {value}
      </dd>
    </>
  )
}

function ModelPicker({
  isCustom,
  m,
  models,
  onChooseCustom,
  onChooseModel,
  selected,
}: {
  isCustom: boolean
  m: WebMessages
  models: readonly AdminPricingModel[]
  onChooseCustom(): void
  onChooseModel(model: AdminPricingModel): void
  selected: AdminPricingModel | undefined
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const needle = search.trim().toLowerCase()
  const matching = models.filter((model) =>
    `${model.displayName} ${model.provider} ${model.model}`.toLowerCase().includes(needle))

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setSearch('')
        }
      }}
      open={open}
    >
      <PopoverTrigger asChild>
        <Button
          aria-expanded={open}
          className="h-8 w-full justify-between bg-muted px-2 font-normal hover:bg-accent"
          role="combobox"
          type="button"
          variant="ghost"
        >
          <span className="truncate">
            {isCustom
              ? m.admin_pricing_field_model_custom()
              : selected?.displayName ?? m.admin_pricing_field_model_placeholder()}
          </span>
          <ChevronDown aria-hidden="true" className="shrink-0 text-muted-foreground" size={16} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] min-w-64 max-w-[calc(100vw-2rem)] p-0"
      >
        <Command loop shouldFilter={false}>
          <CommandInput
            onValueChange={setSearch}
            placeholder={m.admin_pricing_field_model_placeholder()}
            value={search}
          />
          <CommandList>
            {matching.map((model) => (
              <CommandItem
                key={`${model.provider}:${model.model}`}
                onSelect={() => {
                  onChooseModel(model)
                  setOpen(false)
                }}
                value={modelIdentity(model)}
              >
                <Check
                  className={cn(
                    'shrink-0',
                    selected && modelIdentity(selected) === modelIdentity(model) ? 'opacity-100' : 'opacity-0',
                  )}
                  size={16}
                />
                <span className="grid min-w-0">
                  <span className="truncate">{model.displayName}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {model.provider}/{model.model}
                  </span>
                </span>
                {model.activeRuleCount === 0 ? (
                  <span className="ml-auto shrink-0 text-xs text-warning">
                    {m.admin_pricing_summary_unpriced()}
                  </span>
                ) : null}
              </CommandItem>
            ))}
            <CommandItem
              onSelect={() => {
                onChooseCustom()
                setOpen(false)
              }}
              value="__custom"
            >
              <Check className="shrink-0 opacity-0" size={16} />
              {m.admin_pricing_field_model_custom()}
            </CommandItem>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
