import { createFileRoute } from '@tanstack/react-router'
import { VoucherRedemptionPanel } from '../features/growth/components/voucher-redemption-panel'

export const Route = createFileRoute('/account/vouchers')({ component: VoucherRedemptionPanel })
