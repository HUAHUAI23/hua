import { useState } from 'react'
import type { KnowledgeRuntimeState } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField, knowledgeLabel } from './KnowledgeShared'
import { UnsavedKnowledgeGuard } from './UnsavedKnowledgeGuard'
import { Checkbox } from '@mina/ui/components/checkbox'

export function KnowledgeRuntimeForm({ initial, close }: { initial: KnowledgeRuntimeState; close(): void }) {
  const m = useMessages(), [draft, setDraft] = useState(initial), [dirty, setDirty] = useState(false), [closing, setClosing] = useState(false)
  const mutation = useKnowledgeMutation(() => knowledgeApi.saveRuntimeSettings({ enabled: draft.enabled, enabledStages: draft.enabledStages, rollout: draft.rollout, expectedRevision: initial.revision }))
  const save = async () => { try { await mutation.mutateAsync(undefined); setDirty(false); close(); return true } catch { return false } }
  const change = (next: KnowledgeRuntimeState) => { setDraft(next); setDirty(true) }
  return <form onSubmit={event => { event.preventDefault(); void save() }} className="grid gap-3 rounded-md border p-4">
    <UnsavedKnowledgeGuard dirty={dirty && !mutation.isPending} save={save} closing={closing} discard={close} stay={() => setClosing(false)} discardOnNavigation={close} />
    <h2 className="m-0 text-base font-medium">{m.knowledge_runtime_settings()}</h2><p className="m-0 text-sm text-muted-foreground">{m.knowledge_runtime_hint()}</p><KnowledgeError error={mutation.error} />
    <fieldset disabled={mutation.isPending} className="grid gap-3"><label className="flex gap-2 text-sm"><Checkbox checked={draft.enabled} onCheckedChange={picked => change({ ...draft, enabled: picked === true })} />{m.knowledge_runtime_enabled()}</label>
      <div className="flex flex-wrap gap-4">{(['storyboard', 'image_prompt', 'video_prompt'] as const).map(stage => <label key={stage} className="flex gap-2 text-sm"><Checkbox checked={draft.enabledStages.includes(stage)} onCheckedChange={() => change({ ...draft, enabledStages: draft.enabledStages.includes(stage) ? draft.enabledStages.filter(value => value !== stage) : [...draft.enabledStages, stage] })} />{knowledgeLabel(m, stage)}</label>)}</div>
      <label className="flex gap-2 text-sm"><Checkbox checked={draft.rollout.adminOnly} onCheckedChange={picked => change({ ...draft, rollout: { ...draft.rollout, adminOnly: picked === true } })} />{m.knowledge_runtime_admin_only()}</label>
      <KnowledgeField label={m.knowledge_runtime_percentage()}><Input type="number" min={0} max={100} value={draft.rollout.percentage} onChange={event => change({ ...draft, rollout: { ...draft.rollout, percentage: Number(event.target.value) } })} /></KnowledgeField>
    </fieldset><div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => dirty ? setClosing(true) : close()}>{m.knowledge_cancel()}</Button><Button disabled={!dirty || mutation.isPending || Boolean(mutation.error)}>{m.knowledge_save_new_version()}</Button></div>
  </form>
}
