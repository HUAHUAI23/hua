import { createFileRoute } from '@tanstack/react-router'
import { AdminOrdersPanel } from '../features/growth/components/admin-orders-panel'
import { growthWorkspaceSearchSchema } from '../features/growth/domain/growth-workspace'

export const Route = createFileRoute('/admin/orders')({
  component: GrowthWorkspaceRoute,
  validateSearch: growthWorkspaceSearchSchema,
})
function GrowthWorkspaceRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  return <AdminOrdersPanel search={search} onChange={patch => {
    void navigate({ search: previous => ({ ...previous, ...patch }), replace: true })
  }} />
}
