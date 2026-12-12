import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { AdminMembershipImportPanel } from '../features/growth/components/admin-membership-import-panel'

export const Route = createFileRoute('/admin/membership-import')({
  validateSearch: (search: Record<string, unknown>): { batch?: string } => typeof search.batch === 'string' && search.batch.length <= 100 ? { batch: search.batch } : {},
  component: MembershipImportPage,
})
function MembershipImportPage() {
  const { batch } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  return <AdminMembershipImportPanel batchId={batch} selectBatch={id => { void navigate({ search: id ? { batch: id } : {}, replace: true }) }} />
}
