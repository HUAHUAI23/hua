import { useEffect, useState } from 'react'
import { z } from 'zod'
import { KnowledgeUsageListQuerySchema, type KnowledgeModelProfileDetail, type KnowledgeModelProfileVersion } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { SelectField } from '@mina/ui/components/select-field'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField, knowledgeLabel } from '../components/KnowledgeShared'
import { KnowledgeModelForm, KnowledgeModelVersionInfo } from '../components/KnowledgeModelForm'
import { KnowledgeCredentialRevokeDialog } from '../components/KnowledgeCredentialRevokeDialog'
import { KnowledgeUsagePanel } from '../components/KnowledgeUsagePanel'
import { KnowledgeRetrievalModelSettings } from '../components/KnowledgeRetrievalModelSettings'

export const knowledgeModelsSearchSchema = KnowledgeUsageListQuerySchema.extend({ view: z.enum(['models', 'usage']).default('models'), profile: z.string().max(160).optional(), version: z.string().max(160).optional() })
export type KnowledgeModelsSearch = z.infer<typeof knowledgeModelsSearchSchema>
export function KnowledgeModelsPage({ search, navigate }: { search: KnowledgeModelsSearch; navigate(search: KnowledgeModelsSearch): void }) {
  const m = useMessages(), [creating, setCreating] = useState(false), [editing, setEditing] = useState<KnowledgeModelProfileDetail>(), [revoke, setRevoke] = useState<{ profile: KnowledgeModelProfileDetail; version: KnowledgeModelProfileVersion }>()
  useEffect(() => { if (search.view !== 'models') { setCreating(false); setEditing(undefined) } }, [search.view])
  const profiles = useKnowledgeQuery(['model-profiles'], knowledgeApi.modelProfiles, search.view === 'models')
  const detail = useKnowledgeQuery(['model-profile', search.profile], signal => knowledgeApi.modelProfile(search.profile!, signal), search.view === 'models' && Boolean(search.profile))
  const viewed = detail.data?.versions.find(version => version.id === search.version) ?? detail.data?.version
  const closeForm = () => { setCreating(false); setEditing(undefined) }
  const navigation = <div className="flex flex-wrap gap-2"><Button variant={search.view === 'models' ? 'secondary' : 'outline'} onClick={() => navigate({ ...search, view: 'models' })}>{m.knowledge_models()}</Button><Button variant={search.view === 'usage' ? 'secondary' : 'outline'} onClick={() => navigate({ ...search, view: 'usage' })}>{m.knowledge_usage()}</Button></div>
  if (search.view === 'usage') { const { view: _view, profile: _profile, version: _version, ...query } = search; return <div className="grid gap-4">{navigation}<KnowledgeUsagePanel query={query} change={query => navigate({ ...search, ...query })} /></div> }
  return <div className="grid gap-4">{navigation}<p className="m-0 text-sm text-muted-foreground">{m.knowledge_model_profiles_hint()}</p><p className="m-0 text-sm text-muted-foreground">{m.knowledge_initial_index_hint()}</p><div><Button disabled={creating || Boolean(editing)} onClick={() => setCreating(true)}>{m.knowledge_model_new()}</Button></div>
    {creating || editing ? <KnowledgeModelForm key={editing?.id ?? 'new'} {...(editing ? { initial: editing } : {})} close={closeForm} saved={profile => { closeForm(); navigate({ ...search, profile: profile.id, version: profile.headVersionId }) }} /> : null}
    <KnowledgeRetrievalModelSettings />
    <KnowledgeError error={profiles.error ?? detail.error} retry={() => { void profiles.refetch(); if (search.profile) void detail.refetch() }} />
    {profiles.isLoading ? <p>{m.knowledge_loading()}</p> : !profiles.data?.items.length ? <p className="text-sm text-muted-foreground">{m.knowledge_models_empty()}</p> : <ul className="m-0 grid list-none gap-3 p-0 md:grid-cols-2">{profiles.data.items.map(profile => <li key={profile.id} className={`grid min-w-0 gap-2 rounded-md border p-4 ${search.profile === profile.id ? 'ring-1 ring-ring' : ''}`}><button disabled={creating || Boolean(editing)} className="break-words text-left text-sm font-medium hover:underline disabled:opacity-50" onClick={() => navigate({ ...search, profile: profile.id, version: profile.headVersionId })}>{knowledgeLabel(m, profile.purpose)} · {profile.version.model}</button><span className="break-words text-xs text-muted-foreground">{profile.version.baseUrl}</span><span className="text-xs">{profile.version.credentialRevoked ? m.knowledge_model_revoked() : m.knowledge_model_key_available()}</span></li>)}</ul>}
    {detail.data && viewed ? <section aria-label={m.knowledge_model_details()} className="grid min-w-0 gap-3 rounded-md border p-4"><header className="flex flex-wrap items-center justify-between gap-3"><h2 className="m-0 text-base font-medium">{knowledgeLabel(m, detail.data.purpose)} · {viewed.model}</h2><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={creating || Boolean(editing) || Boolean(detail.data.retiredAt)} onClick={() => setEditing(detail.data)}>{m.knowledge_model_edit_current()}</Button><Button variant="outline" disabled={creating || Boolean(editing) || viewed.credentialRevoked || detail.isFetching} onClick={() => setRevoke({ profile: detail.data!, version: viewed })}>{m.knowledge_model_revoke()}</Button></div></header>
      <KnowledgeField label={m.knowledge_history()}><SelectField aria-label={m.knowledge_history()} className="min-w-0" value={viewed.id} onValueChange={version => navigate({ ...search, version })} options={detail.data.versions.map(version => ({ value: version.id, label: `${version.model} · ${new Date(version.createdAt).toLocaleString()}${version.id === detail.data!.headVersionId ? ` · ${m.knowledge_current_version()}` : ''}` }))} /></KnowledgeField>
      <p className="m-0 text-sm">{viewed.credentialRevoked ? m.knowledge_model_revoked() : m.knowledge_model_key_available()}</p><KnowledgeModelVersionInfo version={viewed} />
    </section> : null}
    {revoke ? <KnowledgeCredentialRevokeDialog profile={revoke.profile} version={revoke.version} close={() => { setRevoke(undefined); void detail.refetch() }} /> : null}
  </div>
}
