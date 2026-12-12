import { useMessages } from '../../../../app/i18n-provider'
import type { ClientModelSpec } from '../registry/client-model-registry'
import type { NodeTaskFormApi } from '../form-context'

interface AdvancedConfigGroupProps {
  form: NodeTaskFormApi
  spec: ClientModelSpec
}

export function AdvancedConfigGroup({ form, spec }: AdvancedConfigGroupProps) {
  const m = useMessages()

  return (
    <div className="grid max-h-[min(65dvh,480px)] min-h-0 content-start gap-1 overflow-y-auto px-3 py-2 [scrollbar-gutter:stable]">
      {spec.AdvancedFields
        ? <spec.AdvancedFields fields="params" form={form} />
        : <p className="m-0 py-2 text-sm text-muted-foreground">{m.workflow_canvas_no_advanced_fields()}</p>}
    </div>
  )
}
