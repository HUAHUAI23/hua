import { useEffect, useState } from 'react'
import { Link, Outlet } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../../../auth/components/auth-provider'
import { AdminPageShell } from '../../components/AdminPageShell'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeKeys } from '../api/knowledge-keys'

export function KnowledgeShell() {
  const m = useMessages(), { user, session } = useAuth(), cache = useQueryClient()
  const [denied, setDenied] = useState(false)
  useEffect(() => {
    setDenied(false)
    const revoke = () => { setDenied(true); void cache.cancelQueries({ queryKey: knowledgeKeys.all }); cache.removeQueries({ queryKey: knowledgeKeys.all }) }
    window.addEventListener('knowledge:access-denied', revoke)
    if (user?.role !== 'admin') revoke()
    return () => { window.removeEventListener('knowledge:access-denied', revoke); void cache.cancelQueries({ queryKey: knowledgeKeys.all }); cache.removeQueries({ queryKey: knowledgeKeys.all }) }
  }, [cache, user?.role, user?.id, session?.id])
  return <AdminPageShell title={m.knowledge_title()} description={m.knowledge_description()}>
    {denied ? <p role="alert" className="text-sm text-destructive">{m.admin_access_required()}</p> : user?.role === 'admin' ? <>
      <nav aria-label={m.knowledge_title()} className="flex flex-wrap gap-2 border-b pb-3">
        {[['/admin/knowledge', m.knowledge_bases()], ['/admin/knowledge/entries', m.knowledge_entries()], ['/admin/knowledge/relations', m.knowledge_relations()], ['/admin/knowledge/imports', m.knowledge_sources()], ['/admin/knowledge/models', m.knowledge_models_and_usage()], ['/admin/knowledge/releases', m.knowledge_releases()], ['/admin/knowledge/lab', m.knowledge_lab()]].map(([to, label]) => <Link key={to} to={to!} activeOptions={{ exact: true }} activeProps={{ className: 'bg-accent font-medium' }} className="rounded-md px-3 py-2 text-sm hover:bg-accent">{label}</Link>)}
      </nav><Outlet />
    </> : null}
  </AdminPageShell>
}
