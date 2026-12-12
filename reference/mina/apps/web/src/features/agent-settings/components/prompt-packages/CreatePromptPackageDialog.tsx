import { useEffect, useState } from 'react'
import { Loader2, PackagePlus } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import { useAuth } from '../../../auth/components/auth-provider'

import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { PromptPackageMetadataFields, type PromptPackageMetadataValue } from './PromptPackageMetadataFields'

type CreateMode = 'blank' | 'system_default'

const initialMetadata = (): PromptPackageMetadataValue => ({
  description: '',
  name: '',
})

export function CreatePromptPackageDialog({
  onCreate,
  onCreated,
  onOpenChange,
  open,
}: {
  onCreate(input: PromptPackageMetadataValue & { mode: CreateMode }): Promise<{ id: string }>
  onCreated(packageId: string): void
  onOpenChange(open: boolean): void
  open: boolean
}) {
  const { messages: m } = useI18n()
  const [metadata, setMetadata] = useState<PromptPackageMetadataValue>(initialMetadata)
  const [isPending, setIsPending] = useState(false)
  const isAdmin = useAuth().user?.role === 'admin'
  const mode: CreateMode = isAdmin ? 'system_default' : 'blank'
  const [error, setError] = useState<unknown>()

  useEffect(() => {
    if (open) {
      setMetadata(initialMetadata())
      setError(undefined)
    }
  }, [open])

  const submit = async () => {
    if (!metadata.name.trim()) {
      return
    }
    setIsPending(true)
    setError(undefined)
    try {
      const response = await onCreate({ ...metadata, mode })
      onOpenChange(false)
      onCreated(response.id)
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
          <DialogTitle>{m.agent_settings_prompt_package_create()}</DialogTitle>
          <DialogDescription>{isAdmin ? m.prompt_package_create_admin_hint() : m.prompt_package_create_user_hint()}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <PromptPackageMetadataFields onChange={setMetadata} value={metadata} />
          {error ? <p className="m-0 text-xs text-destructive">{getErrorMessage(error, m.agent_settings_save_failed())}</p> : null}
        </div>
        <DialogFooter>
          <Button disabled={isPending} onClick={() => onOpenChange(false)} type="button" variant="outline">
            {m.agent_settings_cancel()}
          </Button>
          <Button disabled={!metadata.name.trim() || isPending} onClick={submit} type="button">
            {isPending ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : <PackagePlus aria-hidden className="size-3.5" />}
            {m.agent_settings_prompt_package_create()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
