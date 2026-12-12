/**
 * The language-model knobs, phrased as decisions instead of raw numbers: how long a silent model is
 * given, and how much it can take and write. Every field has a working default, so the common case
 * is to leave it alone; the presets cover the rest without arithmetic.
 */
import type { PropsWithChildren, ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import type { DetectedModelCapability, ModelEndpointLimits, ModelExecutionLimits, ModelRequestLimits, ProtocolCompliance, QualityReviewSettings } from '@mina/contracts/schemas/model-call'
import { DEFAULT_MAX_OUTPUT_TOKENS, DEFAULT_USER_MODEL_CONCURRENCY, defaultModelExecutionLimits, defaultQualityReviewSettings, MAX_CONTEXT_WINDOW_TOKENS, MAX_ENDPOINT_CONCURRENCY, MAX_ONE_SHOT_TIMEOUT_MS, MAX_OUTPUT_TOKENS, MAX_STREAM_SAFETY_MS } from '@mina/contracts/schemas/model-call'
import { Button } from '@mina/ui/components/button'
import { SelectField } from '@mina/ui/components/select-field'
import { Switch } from '@mina/ui/components/switch'

import { useI18n, useMessages } from '../../app/i18n-provider'
import { formatDurationText } from '../form/DurationField'
import { formatTokenCount, PresetDurationField, PresetNumberField } from '../form/PresetNumberField'
import { ConnectionField } from './connection-fields'

const OUTPUT_PRESETS = [32_768, 16_384, 8_192] as const
const CONTEXT_PRESETS = [128_000, 200_000, 1_000_000] as const
const CONCURRENCY_PRESETS = [4, 8, 16] as const
const tokens = (values: readonly number[]) => values.map(value => ({ value, label: formatTokenCount(value) }))
const seconds = (ms: number) => Math.round(ms / 1000)

/** A titled group of settings: one line says what it is for, the fields follow in two columns. */
export function SettingsGroup({ title, hint, action, children }: PropsWithChildren<{ title: string; hint?: string; action?: ReactNode }>) {
  return <section className="grid gap-4">
    <div className="grid gap-1">
      <div className="flex min-h-6 items-center justify-between gap-3">
        <h3 className="m-0 text-sm font-medium">{title}</h3>
        {action}
      </div>
      {hint ? <p className="m-0 max-w-2xl text-xs leading-5 text-muted-foreground">{hint}</p> : null}
    </div>
    <div className="grid gap-x-6 gap-y-5 md:grid-cols-2">{children}</div>
  </section>
}

const TIMEOUT_FIELDS = [
  { key: 'firstChunkTimeoutMs', presets: [120, 300, 600, 1200], minSeconds: 10, maxSeconds: 1800 },
  { key: 'idleTimeoutMs', presets: [60, 180, 300, 600], minSeconds: 5, maxSeconds: 1800 },
  { key: 'streamTimeoutMs', presets: [1800, 3600, 7200, 14_400], minSeconds: 60, maxSeconds: MAX_STREAM_SAFETY_MS / 1000 },
  { key: 'oneShotTimeoutMs', presets: [300, 600, 1200, 1800], minSeconds: 10, maxSeconds: MAX_ONE_SHOT_TIMEOUT_MS / 1000 },
] as const satisfies ReadonlyArray<{ key: keyof ModelExecutionLimits; presets: readonly number[]; minSeconds: number; maxSeconds: number }>

/**
 * How long a call may stay silent, and how long it may run. A stream that keeps writing is never
 * cut short; a request that answers in one piece only has its total. Each hint names its default,
 * and one action brings every field back to it.
 */
export function LanguageTimeouts({ limits, onChange }: { limits: ModelExecutionLimits; onChange(limits: ModelExecutionLimits): void }) {
  const m = useMessages()
  const defaults = defaultModelExecutionLimits()
  const copy: Record<keyof ModelExecutionLimits, { label: string; hint(duration: string): string }> = {
    firstChunkTimeoutMs: { label: m.system_ai_first_chunk_timeout(), hint: duration => m.system_ai_first_chunk_timeout_hint({ duration }) },
    idleTimeoutMs: { label: m.system_ai_idle_timeout(), hint: duration => m.system_ai_idle_timeout_hint({ duration }) },
    streamTimeoutMs: { label: m.system_ai_stream_timeout(), hint: duration => m.system_ai_stream_timeout_hint({ duration }) },
    oneShotTimeoutMs: { label: m.system_ai_one_shot_timeout(), hint: duration => m.system_ai_one_shot_timeout_hint({ duration }) },
  }
  const customized = TIMEOUT_FIELDS.some(({ key }) => limits[key] !== defaults[key])
  return <SettingsGroup title={m.system_ai_timeouts_title()} hint={m.system_ai_timeouts_hint()}
    action={customized ? <Button type="button" variant="ghost" size="xs" onClick={() => onChange(defaults)}><RotateCcw />{m.system_ai_timeouts_reset()}</Button> : null}>
    {TIMEOUT_FIELDS.map(({ key, presets, minSeconds, maxSeconds }) => <ConnectionField key={key} label={copy[key].label}
      hint={copy[key].hint(formatDurationText(seconds(defaults[key]), m))}>
      <PresetDurationField ariaLabel={copy[key].label} seconds={seconds(limits[key])} presets={presets} minSeconds={minSeconds} maxSeconds={maxSeconds}
        onChange={value => onChange({ ...limits, [key]: (value ?? seconds(defaults[key])) * 1000 })} />
    </ConnectionField>)}
  </SettingsGroup>
}

const REVIEW_FIELDS = [
  { key: 'firstOutputTimeoutMs', presets: [60, 90, 180, 300], minSeconds: 10, maxSeconds: 600 },
  { key: 'idleTimeoutMs', presets: [30, 60, 180, 300], minSeconds: 5, maxSeconds: 300 },
  { key: 'totalTimeoutMs', presets: [120, 180, 300, 600], minSeconds: 30, maxSeconds: 900 },
] as const satisfies ReadonlyArray<{ key: Exclude<keyof QualityReviewSettings, 'enabled'>; presets: readonly number[]; minSeconds: number; maxSeconds: number }>

/**
 * The advisory review runs before a task finishes, bounded by its remaining time.
 * Its windows follow visible output, allowing a reasoning model to think before writing.
 */
export function QualityReviewTimeouts({ settings, onChange }: { settings: QualityReviewSettings; onChange(settings: QualityReviewSettings): void }) {
  const m = useMessages()
  const defaults = defaultQualityReviewSettings()
  const copy: Record<(typeof REVIEW_FIELDS)[number]['key'], { label: string; hint(duration: string): string }> = {
    firstOutputTimeoutMs: { label: m.system_ai_review_first_output(), hint: duration => m.system_ai_review_first_output_hint({ duration }) },
    idleTimeoutMs: { label: m.system_ai_review_idle(), hint: duration => m.system_ai_review_idle_hint({ duration }) },
    totalTimeoutMs: { label: m.system_ai_review_total(), hint: duration => m.system_ai_review_total_hint({ duration }) },
  }
  const customized = JSON.stringify(settings) !== JSON.stringify(defaults)
  return <SettingsGroup title={m.system_ai_review_title()} hint={m.system_ai_review_hint()}
    action={customized ? <Button type="button" variant="ghost" size="xs" onClick={() => onChange(defaults)}><RotateCcw />{m.system_ai_timeouts_reset()}</Button> : null}>
    <label className="flex items-center justify-between gap-4 md:col-span-2">
      <span className="grid gap-0.5">
        <span className="text-sm font-medium">{m.system_ai_review_enabled()}</span>
        <span className="text-xs leading-5 text-muted-foreground">{m.system_ai_review_enabled_hint()}</span>
      </span>
      <Switch checked={settings.enabled} onCheckedChange={checked => onChange({ ...settings, enabled: checked === true })} />
    </label>
    {settings.enabled ? REVIEW_FIELDS.map(({ key, presets, minSeconds, maxSeconds }) => <ConnectionField key={key} label={copy[key].label}
      hint={copy[key].hint(formatDurationText(seconds(defaults[key]), m))}>
      <PresetDurationField ariaLabel={copy[key].label} seconds={seconds(settings[key])} presets={presets} minSeconds={minSeconds} maxSeconds={maxSeconds}
        onChange={value => onChange({ ...settings, [key]: (value ?? seconds(defaults[key])) * 1000 })} />
    </ConnectionField>) : null}
  </SettingsGroup>
}

const omitUndefined = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T

/** The platform pool's default capacity: unset means "let the upstream decide". */
export function LanguageCapacity({ limits, onChange }: { limits: ModelRequestLimits; onChange(limits: ModelRequestLimits): void }) {
  const { locale, messages: m } = useI18n()
  const set = (patch: Partial<ModelRequestLimits>) => onChange(omitUndefined({ ...limits, ...patch }))
  return <SettingsGroup title={m.system_ai_capacity_title()} hint={m.system_ai_capacity_hint()}>
    <ConnectionField label={m.system_ai_output_limit()} hint={m.system_ai_output_limit_hint({ tokens: formatTokenCount(DEFAULT_MAX_OUTPUT_TOKENS) })}>
      <PresetNumberField ariaLabel={m.system_ai_output_limit()} value={limits.maxOutputTokens} unsetLabel={m.settings_auto()}
        presets={tokens(OUTPUT_PRESETS)} min={256} max={MAX_OUTPUT_TOKENS} step={1024} largeStep={8192} suffix="Token" customStart={DEFAULT_MAX_OUTPUT_TOKENS}
        onChange={value => set({ maxOutputTokens: value })} />
    </ConnectionField>
    <ConnectionField label={m.system_ai_context_limit()} hint={m.system_ai_context_limit_hint()}>
      <PresetNumberField ariaLabel={m.system_ai_context_limit()} value={limits.contextWindowTokens} unsetLabel={m.settings_unlimited()}
        presets={tokens(CONTEXT_PRESETS)} min={4096} max={MAX_CONTEXT_WINDOW_TOKENS} step={1000} largeStep={32_000} suffix="Token" customStart={128_000}
        onChange={value => set({ contextWindowTokens: value })} />
    </ConnectionField>
    <ConnectionField label={m.system_ai_input_limit()} hint={m.system_ai_input_limit_hint()}>
      <PresetNumberField ariaLabel={m.system_ai_input_limit()} value={limits.maxInputCharacters} unsetLabel={m.settings_unlimited()}
        presets={[200_000, 500_000].map(value => ({ value, label: m.system_ai_characters({ count: new Intl.NumberFormat(locale, { notation: 'compact' }).format(value) }) }))}
        min={1000} max={10_000_000} step={10_000} largeStep={100_000} customStart={500_000}
        onChange={value => set({ maxInputCharacters: value })} />
    </ConnectionField>
  </SettingsGroup>
}

/**
 * One channel's or connection's model, as whoever configured it knows it. Empty learns it: the
 * first rejection names the real bound, and the route remembers it.
 */
export function ModelCapabilityFields({ limits, onChange, detected = [], onResetDetected, resetting = false }: {
  limits: ModelEndpointLimits
  onChange(limits: ModelEndpointLimits): void
  detected?: readonly DetectedModelCapability[]
  onResetDetected?(): void
  resetting?: boolean
}) {
  const m = useMessages()
  const set = (patch: Partial<ModelEndpointLimits>) => onChange(omitUndefined({ ...limits, ...patch }))
  return <section className="grid gap-4" aria-labelledby="model-capability-title">
    <div className="grid gap-1">
      <h3 id="model-capability-title" className="m-0 text-sm font-medium">{m.ai_model_capability_title()}</h3>
      <p className="m-0 text-xs leading-5 text-muted-foreground">{m.ai_model_capability_hint()}</p>
    </div>
    <ConnectionField label={m.system_ai_output_limit()} hint={m.ai_model_output_limit_hint()}>
      <PresetNumberField ariaLabel={m.system_ai_output_limit()} value={limits.maxOutputTokens} unsetLabel={m.settings_auto()}
        presets={tokens(OUTPUT_PRESETS)} min={256} max={MAX_OUTPUT_TOKENS} step={1024} largeStep={8192} suffix="Token" customStart={DEFAULT_MAX_OUTPUT_TOKENS}
        onChange={value => set({ maxOutputTokens: value })} />
    </ConnectionField>
    <ConnectionField label={m.system_ai_context_limit()} hint={m.ai_model_context_limit_hint()}>
      <PresetNumberField ariaLabel={m.system_ai_context_limit()} value={limits.contextWindowTokens} unsetLabel={m.settings_unlimited()}
        presets={tokens([32_000, ...CONTEXT_PRESETS])} min={4096} max={MAX_CONTEXT_WINDOW_TOKENS} step={1000} largeStep={32_000} suffix="Token" customStart={128_000}
        onChange={value => set({ contextWindowTokens: value })} />
    </ConnectionField>
    <ConnectionField label={m.system_ai_first_chunk_timeout()} hint={m.ai_model_first_chunk_hint()}>
      <PresetDurationField ariaLabel={m.system_ai_first_chunk_timeout()} unsetLabel={m.ai_model_follow_platform()}
        seconds={limits.firstChunkTimeoutMs === undefined ? undefined : seconds(limits.firstChunkTimeoutMs)}
        presets={[300, 600, 1200]} minSeconds={10} maxSeconds={1800}
        onChange={value => set({ firstChunkTimeoutMs: value === undefined ? undefined : value * 1000 })} />
    </ConnectionField>
    <ConnectionField label={m.ai_model_concurrency()} hint={m.ai_model_concurrency_hint()}>
      <PresetNumberField ariaLabel={m.ai_model_concurrency()} value={limits.concurrency} unsetLabel={m.ai_model_follow_platform()}
        presets={CONCURRENCY_PRESETS.map(value => ({ value, label: String(value) }))} min={1} max={MAX_ENDPOINT_CONCURRENCY} step={1} largeStep={4}
        customStart={DEFAULT_USER_MODEL_CONCURRENCY} onChange={value => set({ concurrency: value })} />
    </ConnectionField>
    <ConnectionField label={m.ai_model_tool_protocol()} hint={m.ai_model_tool_protocol_hint()}>
      <SelectField className="h-8 w-full" value={limits.toolProtocol ?? 'auto'}
        options={[{ value: 'auto', label: m.ai_model_tool_protocol_auto() }, { value: 'text', label: m.ai_model_tool_protocol_text() }]}
        onValueChange={value => set({ toolProtocol: value === 'text' ? 'text' : undefined })} />
    </ConnectionField>
    <DetectedCapabilities detected={detected} {...(onResetDetected ? { onReset: onResetDetected } : {})} resetting={resetting} />
  </section>
}

/** What the upstream itself established, so nobody wonders why a request went out at 8K. */
export function DetectedCapabilities({ detected, onReset, resetting = false }: {
  detected: readonly DetectedModelCapability[]; onReset?(): void; resetting?: boolean
}) {
  const m = useMessages()
  if (!detected.length) return null
  return <div className="grid gap-2 rounded-md bg-muted px-3 py-2.5">
    <div className="flex items-center justify-between gap-3">
      <p className="m-0 text-xs font-medium">{m.ai_model_detected_title()}</p>
      {onReset ? <Button type="button" variant="ghost" size="xs" disabled={resetting} onClick={onReset}><RotateCcw />{m.ai_model_detected_reset()}</Button> : null}
    </div>
    <ul className="m-0 grid list-none gap-1 p-0">
      {detected.map(item => <li key={item.model} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs leading-5">
        <span className="min-w-0 truncate font-mono text-foreground">{item.model}</span>
        <span className="text-muted-foreground">{[
          item.maxOutputTokens !== undefined ? m.ai_model_detected_output({ tokens: formatTokenCount(item.maxOutputTokens) }) : '',
          item.contextWindowTokens !== undefined ? m.ai_model_detected_context({ tokens: formatTokenCount(item.contextWindowTokens) }) : '',
          item.tokenParameter === 'max_completion_tokens' ? m.ai_model_detected_parameter() : '',
          item.toolCalling === true ? m.ai_model_detected_tools_native() : item.toolCalling === false ? m.ai_model_detected_tools_text() : '',
        ].filter(Boolean).join(' · ')}</span>
        {item.protocol ? <ProtocolFigures protocol={item.protocol} /> : null}
      </li>)}
    </ul>
    <p className="m-0 text-xs leading-5 text-muted-foreground">{m.ai_model_detected_hint()}</p>
  </div>
}

/** How the model kept to the agent's tool protocol this week: steps per protocol, then only the slips that happened. */
function ProtocolFigures({ protocol }: { protocol: NonNullable<DetectedModelCapability['protocol']> }) {
  const { locale, messages: m } = useI18n()
  const comma = locale === 'zh-Hans' ? '，' : ', '
  const figures = (label: string, counts: ProtocolCompliance | undefined) => counts?.steps ? [
    label,
    counts.asked ? m.ai_model_protocol_asked({ asked: counts.asked, completed: counts.completed }) : '',
    counts.repaired ? m.ai_model_protocol_repaired({ count: counts.repaired }) : '',
    counts.problems ? m.ai_model_protocol_problems({ count: counts.problems }) : '',
  ].filter(Boolean).join(comma) : ''
  const parts = [
    figures(m.ai_model_protocol_native({ steps: protocol.native?.steps ?? 0 }), protocol.native),
    figures(m.ai_model_protocol_envelope({ steps: protocol.envelope?.steps ?? 0 }), protocol.envelope),
  ].filter(Boolean)
  if (!parts.length) return null
  return <span className="basis-full text-muted-foreground">{m.ai_model_protocol_title()} · {parts.join(' · ')}</span>
}
