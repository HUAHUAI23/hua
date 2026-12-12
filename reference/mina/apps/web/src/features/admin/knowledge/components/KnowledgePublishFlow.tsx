import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { CheckIcon } from 'lucide-react'
import type { CreateKnowledgeRelease, KnowledgeActivePointer, KnowledgeReleaseDetail, KnowledgeReleaseProposal, KnowledgeReleaseProposalExclusion } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Progress } from '@mina/ui/components/progress'
import { Textarea } from '@mina/ui/components/textarea'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { useI18n } from '../../../../app/i18n-provider'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation, useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField, knowledgeLabel, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'
import { KnowledgeRuntimeForm } from './KnowledgeRuntimeForm'
import { Checkbox } from '@mina/ui/components/checkbox'

const STAGES = ['storyboard', 'image_prompt', 'video_prompt'] as const
const exclusionLabel = (m: WebMessages, item: Pick<KnowledgeReleaseProposalExclusion, 'kind' | 'code'>) => {
  if (item.kind === 'relation') return item.code === 'relation_not_approved' ? m.knowledge_publish_issue_relation_not_approved() : knowledgeLabel(m, item.code)
  return ({ projection_missing: m.knowledge_publish_issue_projection_missing(), evidence_missing: m.knowledge_publish_issue_evidence_missing(), stage_not_enabled: m.knowledge_publish_issue_stage_not_enabled(), strong_relation_missing: m.knowledge_publish_issue_strong_relation_missing() } as Record<string, string>)[item.code] ?? item.code
}

function Steps({ current }: { current: 0 | 1 | 2 }) {
  const m = useI18n().messages, labels = [m.knowledge_publish_step_prepare(), m.knowledge_publish_step_build(), m.knowledge_publish_step_activate()]
  return <ol className="m-0 flex list-none flex-wrap items-center gap-x-3 gap-y-2 p-0 text-sm">{labels.map((label, index) => <li key={label} className="flex items-center gap-2" aria-current={index === current ? 'step' : undefined}>
    {index ? <span aria-hidden className="hidden h-px w-6 bg-border sm:block" /> : null}
    <span className={`flex size-6 items-center justify-center rounded-full border text-xs ${index < current ? 'border-primary bg-primary text-primary-foreground' : index === current ? 'border-primary text-primary' : 'text-muted-foreground'}`}>{index < current ? <CheckIcon className="size-3.5" /> : index + 1}</span>
    <span className={index === current ? 'font-medium' : 'text-muted-foreground'}>{label}</span>
  </li>)}</ol>
}
function Confirm({ title, description, action, initialReason, run, close }: { title: string; description: string; action: string; initialReason: string; run(reason: string): Promise<unknown>; close(): void }) {
  const m = useI18n().messages, [reason, setReason] = useState(initialReason), mutation = useKnowledgeMutation(run)
  return <Dialog open onOpenChange={open => { if (!open && !mutation.isPending) close() }}><DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
    <KnowledgeError error={mutation.error} />
    <KnowledgeField label={m.knowledge_reason()}><Textarea maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} /></KnowledgeField>
    <div className="flex justify-end gap-2"><Button variant="outline" disabled={mutation.isPending} onClick={close}>{m.knowledge_cancel()}</Button><Button disabled={!reason.trim() || mutation.isPending} onClick={() => mutation.mutate(reason, { onSuccess: close })}>{action}</Button></div>
  </DialogContent></Dialog>
}

function RuntimeStatus({ serverEnabled }: { serverEnabled: boolean | undefined }) {
  const m = useI18n().messages, settings = useKnowledgeQuery(['runtime-settings'], knowledgeApi.runtimeSettings), [editing, setEditing] = useState(false)
  const enableAll = useKnowledgeMutation(() => knowledgeApi.saveRuntimeSettings({ enabled: true, enabledStages: [...STAGES], rollout: { adminOnly: false, percentage: 100 }, expectedRevision: settings.data!.revision }))
  const value = settings.data
  if (!value) return <KnowledgeError error={settings.error} retry={() => void settings.refetch()} />
  const full = value.enabled && STAGES.every(stage => value.enabledStages.includes(stage)) && !value.rollout.adminOnly && value.rollout.percentage === 100
  const limits = [value.rollout.adminOnly ? m.knowledge_publish_runtime_admin_only() : null, value.rollout.percentage < 100 ? m.knowledge_publish_runtime_percentage({ percentage: value.rollout.percentage }) : null, !value.enabledStages.length ? m.knowledge_publish_runtime_no_stages() : value.enabledStages.length < STAGES.length ? value.enabledStages.map(stage => knowledgeLabel(m, stage)).join(' · ') : null].filter(Boolean).join('，')
  const tone = full && serverEnabled !== false ? 'bg-success' : value.enabled ? 'bg-warning' : 'bg-muted-foreground'
  return <div className="grid gap-2">
    <div className="flex flex-wrap items-center justify-between gap-2"><p className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm"><span className="flex items-center gap-2 font-medium"><span aria-hidden className={`size-2 shrink-0 rounded-full ${tone}`} />{m.knowledge_publish_runtime()}</span><span className="text-muted-foreground">{!value.enabled ? m.knowledge_publish_runtime_off() : full ? m.knowledge_publish_runtime_on() : m.knowledge_publish_runtime_partial({ detail: limits })}</span></p>
      <div className="flex gap-2">{!full ? <Button size="sm" disabled={enableAll.isPending || editing} onClick={() => enableAll.mutate(undefined)}>{m.knowledge_publish_runtime_enable_all()}</Button> : null}<Button size="sm" variant="outline" disabled={editing} onClick={() => setEditing(true)}>{m.knowledge_publish_runtime_adjust()}</Button></div></div>
    {serverEnabled === false ? <p className="m-0 text-sm text-warning">{m.knowledge_publish_runtime_server_off()}</p> : null}
    <KnowledgeError error={enableAll.error} />
    {editing ? <KnowledgeRuntimeForm initial={value} close={() => setEditing(false)} /> : null}
  </div>
}

function Prepare({ proposal, pointer, onManual }: { proposal: KnowledgeReleaseProposal; pointer: KnowledgeActivePointer; onManual(draft: CreateKnowledgeRelease): void }) {
  const m = useI18n().messages, profiles = useKnowledgeQuery(['model-profiles'], knowledgeApi.modelProfiles)
  const [embedding, setEmbedding] = useState(proposal.draft.embeddingProfileVersionId ?? ''), [lexicalConfirmed, setLexicalConfirmed] = useState(false)
  const options = profiles.data?.items.filter(profile => profile.purpose === 'embedding' && !profile.retiredAt && !profile.version.credentialRevoked) ?? []
  const policy = embedding ? proposal.draft.policy : { ...proposal.draft.policy, sourcePolicy: { ...proposal.draft.policy.sourcePolicy, allowLexicalOnlyProduction: true } }
  const draft: CreateKnowledgeRelease = { ...proposal.draft, embeddingProfileVersionId: embedding || null, policy }
  const start = useKnowledgeMutation(async () => { const created = await knowledgeApi.createRelease(draft); return knowledgeApi.buildRelease(created.id, { expectedRevision: created.revision, mode: 'incremental' }) })
  const { changes } = proposal, entries = draft.entityVersionIds.length, unchanged = proposal.upToDate && embedding === (proposal.draft.embeddingProfileVersionId ?? '')
  if (!entries) return <div className="grid gap-2 text-sm"><p className="m-0">{m.knowledge_publish_nothing()}</p><PendingReview count={proposal.pendingReview} /></div>
  return <div className="grid gap-3 text-sm">
    <p className="m-0 font-medium">{m.knowledge_publish_counts({ bases: draft.baseVersionIds.length, entries, relations: draft.relationVersionIds.length })}</p>
    <p className="m-0 text-muted-foreground">{pointer.releaseId ? (unchanged ? m.knowledge_publish_up_to_date() : m.knowledge_publish_changes({ added: changes.added, updated: changes.updated, removed: changes.removed, relations: changes.relations })) : m.knowledge_publish_first()}</p>
    <KnowledgeField label={m.knowledge_publish_embedding()}><KnowledgeSelect value={embedding} onValueChange={picked => { setEmbedding(picked); setLexicalConfirmed(false) }}>
      {options.map(profile => <KnowledgeOption key={profile.id} value={profile.headVersionId}>{profile.version.model} · {profile.version.dimensions}d</KnowledgeOption>)}
      <KnowledgeOption value="">{m.knowledge_publish_lexical_only()}</KnowledgeOption></KnowledgeSelect></KnowledgeField>
    {!embedding ? <div className="grid gap-2 rounded-md border border-warning/40 bg-warning/5 p-3">
      {!options.length ? <p className="m-0">{m.knowledge_publish_embedding_missing()} <Link className="underline" to="/admin/knowledge/models" search={{ page: 1, pageSize: 25, view: 'models' }}>{m.knowledge_publish_go_models()}</Link></p> : null}
      <label className="flex items-start gap-2"><Checkbox checked={lexicalConfirmed} onCheckedChange={picked => setLexicalConfirmed(picked === true)} />{m.knowledge_publish_lexical_confirm()}</label>
    </div> : null}
    {proposal.excluded.length ? <details className="rounded-md border p-3"><summary className="cursor-pointer">{m.knowledge_publish_excluded({ count: proposal.excluded.length })}</summary><ul className="m-0 mt-2 grid max-h-64 gap-1 overflow-auto pl-4">{proposal.excluded.map(item => <li key={item.versionId} className="break-words"><span>{item.title}</span><span className="text-muted-foreground"> · {exclusionLabel(m, item)}</span></li>)}</ul></details> : null}
    <PendingReview count={proposal.pendingReview} />
    {proposal.unresolved.length ? <div role="alert" className="grid gap-1 rounded-md border border-destructive/30 p-3 text-destructive"><p className="m-0">{m.knowledge_publish_blocked()}</p><ul className="m-0 pl-4">{proposal.unresolved.map((issue, index) => <li key={index} className="break-words">{issue.code}: {issue.message}</li>)}</ul></div> : null}
    <KnowledgeError error={start.error ?? profiles.error} />
    <div className="flex flex-wrap gap-2"><Button disabled={start.isPending || Boolean(proposal.unresolved.length) || (!embedding && !lexicalConfirmed) || unchanged} onClick={() => start.mutate(undefined)}>{m.knowledge_publish_start()}</Button><Button variant="outline" disabled={start.isPending} onClick={() => onManual(draft)}>{m.knowledge_publish_manual()}</Button></div>
  </div>
}
function PendingReview({ count }: { count: number }) {
  const m = useI18n().messages
  return count ? <p className="m-0 text-muted-foreground">{m.knowledge_publish_pending_review({ count })} <Link className="underline" to="/admin/knowledge/entries" search={{ page: 1, pageSize: 25, q: '', sort: 'updated_desc', archive: 'active', reviewState: 'pending' }}>{m.knowledge_publish_go_review()}</Link></p> : null
}

function Candidate({ release, pointer }: { release: KnowledgeReleaseDetail; pointer: KnowledgeActivePointer }) {
  const m = useI18n().messages, [dialog, setDialog] = useState<'live' | 'discard'>()
  const latest = release.builds[0], ready = release.builds.find(build => build.status === 'succeeded' && build.reportHash)
  const job = useKnowledgeQuery(['jobs', latest?.jobId], signal => knowledgeApi.job(latest!.jobId!, signal), Boolean(latest?.jobId) && release.status === 'building', false, 2000)
  // A second build with the same spec is a no-op on the server, so only the first failure offers a full rebuild.
  const build = useKnowledgeMutation((mode: 'incremental' | 'full') => knowledgeApi.buildRelease(release.id, { expectedRevision: release.revision, mode }))
  let body: ReactNode
  if (release.status === 'ready' && ready?.report) body = <p className="m-0">{ready.embeddingSpaceId ? m.knowledge_publish_ready({ units: ready.report.counts.projections, embedded: ready.report.counts.embedded, reused: ready.report.counts.reused }) : m.knowledge_publish_ready_lexical({ units: ready.report.counts.projections })}</p>
  else if (release.status === 'building') {
    const progress = job.data?.total ? Math.round(job.data.succeeded / job.data.total * 100) : 0
    body = <div className="grid gap-2"><p className="m-0">{job.data?.state === 'queued' || !job.data ? m.knowledge_publish_queued() : m.knowledge_publish_building()}</p>{job.data ? <><Progress value={progress} aria-label={m.knowledge_job_progress_label()} /><p className="m-0 text-xs text-muted-foreground">{m.knowledge_job_progress({ done: job.data.succeeded, total: job.data.total, failed: job.data.failed })}</p></> : null}</div>
  } else if (release.status === 'failed') body = <div role="alert" className="grid gap-1 text-destructive"><p className="m-0">{m.knowledge_publish_build_failed()}</p><ul className="m-0 pl-4">{[...(latest?.report?.issues.filter(issue => issue.severity === 'blocker') ?? []), ...release.issues].map((issue, index) => <li key={index} className="break-words">{issue.code}: {issue.message}</li>)}{latest?.jobId ? <li><Link className="underline" to="/admin/knowledge/imports" search={{ view: 'jobs', page: 1, pageSize: 25, sort: 'updated_desc', archive: 'all', q: '', job: latest.jobId }}>{m.knowledge_release_job()}</Link></li> : null}</ul></div>
  else body = null
  return <div className="grid gap-3 text-sm">
    <p className="m-0 font-medium">{m.knowledge_publish_candidate({ sequence: release.sequence })} · {m.knowledge_publish_counts({ bases: release.manifest.baseVersionIds.length, entries: release.manifest.entityVersionIds.length, relations: release.manifest.relationVersionIds.length })}</p>
    {body}
    <KnowledgeError error={build.error} />
    <div className="flex flex-wrap gap-2">
      {release.status === 'ready' && ready ? <Button onClick={() => setDialog('live')}>{m.knowledge_publish_go_live()}</Button> : null}
      {release.status === 'draft' ? <Button disabled={build.isPending} onClick={() => build.mutate('incremental')}>{m.knowledge_release_build()}</Button> : null}
      {release.status === 'failed' && release.builds.length < 2 ? <Button disabled={build.isPending} onClick={() => build.mutate('full')}>{m.knowledge_publish_rebuild()}</Button> : null}
      {release.status !== 'building' ? <Button variant="outline" onClick={() => setDialog('discard')}>{m.knowledge_publish_discard()}</Button> : null}
    </div>
    {dialog === 'live' && ready ? <Confirm title={m.knowledge_publish_go_live()} description={m.knowledge_publish_go_live_hint()} action={m.knowledge_publish_go_live()} initialReason={m.knowledge_publish_default_reason({ sequence: release.sequence })} close={() => setDialog(undefined)} run={reason => knowledgeApi.activateRelease(release.id, { buildId: ready.id, reportHash: ready.reportHash!, expectedPointerRevision: pointer.revision, reason })} /> : null}
    {dialog === 'discard' ? <Confirm title={m.knowledge_publish_discard()} description={m.knowledge_release_revoke_hint()} action={m.knowledge_publish_discard()} initialReason={m.knowledge_publish_discard_reason()} close={() => setDialog(undefined)} run={reason => knowledgeApi.revokeRelease(release.id, { expectedRevision: release.revision, expectedPointerRevision: pointer.revision, reason })} /> : null}
  </div>
}

/** Guided path from approved workspace content to a live release: the server
 * proposes every publishable head version, so nobody ticks entries one by one. */
export function KnowledgePublishFlow({ onManual }: { onManual(draft: CreateKnowledgeRelease): void }) {
  const { messages: m, locale } = useI18n()
  const pointer = useKnowledgeQuery(['active-release'], knowledgeApi.activeRelease, true, false, 3000), releases = useKnowledgeQuery(['releases', 1], signal => knowledgeApi.releases(1, signal), true, true, 3000)
  const latest = releases.data?.items[0], liveId = pointer.data?.releaseId ?? null
  // Only the newest release can be in flight; anything older was superseded or already went live.
  const candidateId = latest && !latest.revokedAt && !latest.firstActivatedAt && latest.status !== 'retired' && latest.id !== liveId ? latest.id : undefined
  const candidate = useKnowledgeQuery(['release', candidateId], signal => knowledgeApi.release(candidateId!, signal), Boolean(candidateId), false, 2000)
  const live = useKnowledgeQuery(['release', liveId], signal => knowledgeApi.release(liveId!, signal), Boolean(liveId))
  const proposal = useKnowledgeQuery(['release-proposal'], knowledgeApi.releaseProposal)
  const step: 0 | 1 | 2 = !candidateId ? 0 : candidate.data?.status === 'ready' ? 2 : 1
  const error = pointer.error ?? releases.error ?? candidate.error ?? proposal.error
  return <section aria-label={m.knowledge_publish_title()} className="grid min-w-0 gap-4 rounded-md border p-4">
    <div className="grid gap-1"><h2 className="m-0 text-base font-semibold">{m.knowledge_publish_title()}</h2><p className="m-0 text-sm text-muted-foreground">{m.knowledge_publish_intro()}</p></div>
    <p className="m-0 text-sm">{live.data && pointer.data?.activatedAt ? m.knowledge_publish_live({ sequence: live.data.sequence, date: new Date(pointer.data.activatedAt).toLocaleString(locale) }) + ' · ' + m.knowledge_publish_counts({ bases: live.data.manifest.baseVersionIds.length, entries: live.data.manifest.entityVersionIds.length, relations: live.data.manifest.relationVersionIds.length }) : liveId ? m.knowledge_loading() : m.knowledge_publish_none_live()}</p>
    <RuntimeStatus serverEnabled={proposal.data?.serverRuntimeEnabled} />
    <hr className="m-0 border-border" />
    <Steps current={step} />
    <KnowledgeError error={error} retry={() => { void pointer.refetch(); void releases.refetch(); void proposal.refetch(); if (candidateId) void candidate.refetch() }} />
    {!pointer.data || !releases.data ? <p className="m-0 text-sm">{m.knowledge_loading()}</p>
      : candidateId ? candidate.data ? <Candidate key={candidate.data.id} release={candidate.data} pointer={pointer.data} /> : <p className="m-0 text-sm">{m.knowledge_loading()}</p>
      : proposal.data ? <Prepare key={`${proposal.data.draft.parentId}:${proposal.data.draft.embeddingProfileVersionId}`} proposal={proposal.data} pointer={pointer.data} onManual={onManual} /> : <p className="m-0 text-sm">{m.knowledge_loading()}</p>}
  </section>
}
