import { useEffect, useState } from 'react'
import type { AgentPromptPackage } from '@mina/contracts/modules/agent/prompt-package'
import { Check, Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'

import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { PromptPackageMetadataFields, type PromptPackageMetadataValue } from './PromptPackageMetadataFields'

const metadataFromPackage = (item: AgentPromptPackage): PromptPackageMetadataValue => ({
  description: item.description,
  name: item.name,
})

export function EditPromptPackageDialog({
  item,
  onOpenChange,
  onUpdate,
  open,
}: {
  item: AgentPromptPackage | undefined
  onOpenChange(open: boolean): void
  onUpdate(id: string, input: PromptPackageMetadataValue): Promise<void>
  open: boolean
}) {
  const { messages: m } = useI18n()
  const [metadata, setMetadata] = useState<PromptPackageMetadataValue | undefined>(undefined)
  const [isPending, setIsPending] = useState(false)
  const [error, setError] = useState<unknown>()

  useEffect(() => {
    if (open && item) {
      setMetadata(metadataFromPackage(item))
      setError(undefined)
    }
  }, [item, open])

  const submit = async () => {
    if (!item || !metadata?.name.trim()) {
      return
    }
    setIsPending(true)
    setError(undefined)
    try {
      await onUpdate(item.id, metadata)
      onOpenChange(false)
    } catch (err) {
      setError(err)
    } finally {
      setIsPending(false)
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="bg-surface-container-lowest sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{m.agent_settings_prompt_package_edit_info()}</DialogTitle>
          <DialogDescription>{m.agent_settings_prompt_package_edit_info_hint()}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          {metadata ? <PromptPackageMetadataFields onChange={setMetadata} value={metadata} /> : null}
          {error ? <p className="m-0 text-xs text-destructive">{getErrorMessage(error, m.agent_settings_save_failed())}</p> : null}
        </div>
        <DialogFooter>
          <Button disabled={isPending} onClick={() => onOpenChange(false)} type="button" variant="outline">
            {m.agent_settings_cancel()}
          </Button>
          <Button disabled={!metadata?.name.trim() || isPending} onClick={submit} type="button">
            {isPending ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : <Check aria-hidden className="size-3.5" />}
            {m.agent_settings_save()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
