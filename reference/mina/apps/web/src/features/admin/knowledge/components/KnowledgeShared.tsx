import { Children, isValidElement, useState, type ReactNode } from 'react'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { SelectField, type SelectFieldOption } from '@mina/ui/components/select-field'
import { cn } from '@mina/ui/lib/utils'
import { ZodError } from 'zod'
import { useMessages } from '../../../../app/i18n-provider'
import { ApiClientError, getErrorMessage } from '../../../../lib/http'
import type { WebMessages } from '../../../../lib/i18n-messages'

export const knowledgeLabel = (m: WebMessages, value: string): string => ({
  extraction: m.knowledge_purpose_extraction(), embedding: m.knowledge_purpose_embedding(), reranking: m.knowledge_purpose_reranking(), planning: m.knowledge_purpose_planning(),
  ingest: m.knowledge_job_ingest(), extract: m.knowledge_job_extract(), index: m.knowledge_job_index(), evaluate: m.knowledge_job_evaluate(),
  queued: m.knowledge_job_queued(), running: m.knowledge_job_running(), retry_wait: m.knowledge_job_retry_wait(), succeeded: m.knowledge_job_succeeded(), failed: m.knowledge_job_failed(), canceled: m.knowledge_job_canceled(),
  storyboard: m.knowledge_stage_storyboard(), image_prompt: m.knowledge_stage_image(), video_prompt: m.knowledge_stage_video(),
  concept: m.knowledge_kind_concept(), rule: m.knowledge_kind_rule(), method: m.knowledge_kind_method(), template: m.knowledge_kind_template(), example: m.knowledge_kind_example(),
  draft: m.knowledge_state_draft(), pending: m.knowledge_state_pending(), approved: m.knowledge_state_approved(), changes_requested: m.knowledge_state_changes(), rejected: m.knowledge_state_rejected(), withdrawn: m.knowledge_state_withdrawn(),
  approve: m.knowledge_approve(), reject: m.knowledge_reject(), request_changes: m.knowledge_request_changes(), withdraw: m.knowledge_withdraw(),
  documented: m.knowledge_documented(), anecdotal: m.knowledge_anecdotal(), inferred: m.knowledge_inferred(),
  visual: m.knowledge_slot_visual(), performance: m.knowledge_slot_performance(), sound: m.knowledge_slot_sound(), camera: m.knowledge_slot_camera(), action: m.knowledge_slot_action(), composition: m.knowledge_slot_composition(), structure: m.knowledge_slot_structure(),
  unverified: m.knowledge_unverified(), text_checked: m.knowledge_text_checked(), image_observed: m.knowledge_image_observed(), video_observed: m.knowledge_video_observed(),
  single: m.knowledge_single(), multi: m.knowledge_multi(), synchronous: m.knowledge_synchronous(), voiceover: m.knowledge_voiceover(), inner_monologue: m.knowledge_inner_monologue(), none: m.knowledge_none(),
  support: m.knowledge_support(), counterexample: m.knowledge_counterexample(), supplement: m.knowledge_supplement(), guidance: m.knowledge_guidance(), constraint: m.knowledge_constraint(),
  classified_as: m.knowledge_classified_as(), is_a: m.knowledge_is_a(), requires: m.knowledge_requires(), recommends: m.knowledge_recommends(), conflicts_with: m.knowledge_conflicts_with(), exemplifies: m.knowledge_exemplifies(), supersedes: m.knowledge_supersedes(), curator_assertion: m.knowledge_curator_assertion(),
  endpoint_missing: m.knowledge_endpoint_missing(), endpoint_stale: m.knowledge_endpoint_updated(), endpoint_kind: m.knowledge_endpoint_kind(), self_loop: m.knowledge_self_loop(), duplicate: m.knowledge_duplicate_relation(), cycle: m.knowledge_cycle(), evidence_missing: m.knowledge_evidence_missing(),
}[value] ?? value)
export function KnowledgeError({ error, retry }: { error: unknown; retry?: () => void }) {
  const m = useMessages()
  const issues = error instanceof ZodError ? error.issues : error instanceof ApiClientError ? error.issues : undefined
  const labels: Record<string, string> = { model: m.knowledge_model_name(), baseUrl: m.knowledge_model_endpoint(), apiKey: m.knowledge_model_key(), purpose: m.knowledge_model_purpose(), dimensions: m.knowledge_model_dimensions(), maxInputTokens: m.knowledge_model_max_input(), maxOutputTokens: m.knowledge_model_max_output(), timeoutMs: m.knowledge_model_timeout(), temperature: m.knowledge_model_temperature(), inputUsdPerMillion: m.knowledge_model_input_price(), outputUsdPerMillion: m.knowledge_model_output_price(), maxCallUsd: m.knowledge_model_call_limit(), costUsd: m.knowledge_usage_declared_cost(), reference: m.knowledge_usage_reference(), reason: m.knowledge_reason(), title: m.knowledge_entry_title(), name: m.knowledge_base_name(), key: m.knowledge_base_key(), primaryBaseId: m.knowledge_base(), baseId: m.knowledge_base(), applicability: m.knowledge_when(), projections: m.knowledge_projections(), sources: m.knowledge_sources(), validation: m.knowledge_empirical_validation(), sourceMetadata: m.knowledge_sources(), text: m.knowledge_source_text(), stages: m.knowledge_stages(), enabledStages: m.knowledge_stages(), aliases: m.knowledge_aliases(), summary: m.knowledge_summary() }
  return error ? <div role="alert" className="grid gap-2 rounded-md border border-destructive/30 p-3 text-sm text-destructive">{issues?.length ? <ul className="m-0 grid gap-2 pl-4">{issues.map((issue, index) => <li key={index}><button type="button" className="text-left underline underline-offset-2" onClick={event => {
    const form = event.currentTarget.closest('form')
    const label = issue.path.map(part => labels[String(part)]).filter(Boolean).at(-1)
    const field = Array.from(form?.querySelectorAll('label, section') ?? []).find(element => element.firstElementChild?.textContent === label)
    field?.scrollIntoView({ block: 'center', behavior: 'smooth' }); field?.querySelector<HTMLElement>('input, textarea, select, button')?.focus({ preventScroll: true })
  }}>{issue.path.map(part => labels[String(part)] ?? String(part)).filter(part => part !== 'content').join(' → ')}: {issue.message ?? m.knowledge_failed()}</button></li>)}</ul> : <p className="m-0">{getErrorMessage(error, m.knowledge_failed())}</p>}{retry ? <Button type="button" variant="outline" size="sm" className="w-fit" onClick={retry}>{m.knowledge_retry()}</Button> : null}</div> : null
}
export function KnowledgeField({ label, children }: { label: string; children: ReactNode }) { return <label className="grid min-w-0 gap-1.5 text-sm"><span>{label}</span>{children}</label> }
interface KnowledgeOptionProps { value: string; children: ReactNode; disabled?: boolean | undefined }
/** One choice of a {@link KnowledgeSelect}. It only carries data; the select renders it. */
export function KnowledgeOption(_props: KnowledgeOptionProps): null { return null }

/**
 * The knowledge console's select: the shared `SelectField` (the 32px trigger
 * every other screen uses) with its choices written as children, so a
 * list built with `.map` reads the same as a fixed one. Empty-string values
 * stay selectable — "all", "none" and "—" are ordinary choices here.
 */
export function KnowledgeSelect({ children, className, disabled, onValueChange, value, ...props }: {
  'aria-label'?: string | undefined
  children: ReactNode
  className?: string | undefined
  disabled?: boolean | undefined
  onValueChange(value: string): void
  required?: boolean | undefined
  size?: 'sm' | 'default'
  value: string
}) {
  const options: SelectFieldOption[] = Children.toArray(children).flatMap(child =>
    isValidElement<KnowledgeOptionProps>(child) && child.type === KnowledgeOption
      ? [{ value: child.props.value, label: child.props.children, disabled: child.props.disabled }]
      : [])
  return <SelectField {...props} className={cn('min-w-0', className)} disabled={disabled} onValueChange={onValueChange} options={options} value={value} />
}

export function KnowledgeListInput({ value, onChange }: { value: string[]; onChange(value: string[]): void }) {
  const [text, setText] = useState(value.join(', '))
  return <Input className="h-8" value={text} onChange={event => { setText(event.target.value); onChange(event.target.value.split(/[,，]/).map(item => item.trim()).filter(Boolean)) }} />
}
