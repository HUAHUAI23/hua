import { createFileRoute } from '@tanstack/react-router'
import { AdminRuntimeTuningPanel } from '../features/admin/components/admin-runtime-tuning-panel'

export const Route = createFileRoute('/admin/runtime-tuning')({ component: AdminRuntimeTuningPanel })
