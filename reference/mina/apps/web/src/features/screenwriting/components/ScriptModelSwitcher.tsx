/**
 * The script's own writing model, in the session composer: switching takes effect from the next
 * generation, without a trip to the settings.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Script } from '@mina/contracts/modules/screenwriting'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { LanguageModelSwitcher } from '../../language-models/components/LanguageModelSwitcher'
import { screenwritingClient } from '../api/screenwriting.client'
import { screenwritingKeys } from '../api/keys'

export function ScriptModelSwitcher({ script, disabled = false }: { script: Pick<Script, 'id' | 'llmModel'>; disabled?: boolean }) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const choose = useMutation({
    mutationFn: ({ model }: { model: string | null; name: string | undefined }) => screenwritingClient.scripts.update(script.id, { llmModel: model }),
    onSuccess: async (_saved, { model, name }) => {
      await queryClient.invalidateQueries({ queryKey: screenwritingKeys.overview(script.id) })
      toast.success(model ? m.llm_switcher_saved({ model: name ?? model }) : m.llm_switcher_reset())
    },
    onError: failure => toast.error(getErrorMessage(failure)),
  })
  return <LanguageModelSwitcher use="script" value={script.llmModel} disabled={disabled || choose.isPending}
    onChange={(model, name) => choose.mutate({ model, name })} />
}
