import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { AdminVoucherPanel } from '../features/growth/components/admin-voucher-panel'

export const Route = createFileRoute('/admin/vouchers')({
  validateSearch: (search: Record<string, unknown>): { batch?: string } => typeof search.batch === 'string' && search.batch.length <= 100 ? { batch: search.batch } : {},
  component: AdminVoucherPage,
})

function AdminVoucherPage() {
  const { batch } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  return <AdminVoucherPanel batchId={batch} selectBatch={id => { void navigate({ search: id ? { batch: id } : {}, replace: true }) }} />
}
