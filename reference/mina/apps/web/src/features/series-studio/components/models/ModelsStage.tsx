/** The series' own generation models: what every episode canvas starts from. */
import { useMemo } from 'react'

import { useMessages } from '../../../../app/i18n-provider'
import { WorkspaceModelDefaults } from '../../../agent-settings/components/WorkspaceModelDefaults'
import { GenerationLayerEditor } from '../../../agent-settings/components/GenerationLayerEditor'

export function ModelsStage({ projectId }: { projectId: string }) {
  const m = useMessages()
  const scope = useMemo(() => ({ id: projectId, type: 'project' as const }), [projectId])
  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto grid w-full max-w-3xl gap-6 px-4 py-6 md:py-8">
        <WorkspaceModelDefaults scope={scope} />
        <GenerationLayerEditor
          description={m.studio_models_description()}
          scope={scope}
          title={m.studio_models_title()}
        />
      </div>
    </main>
  )
}
