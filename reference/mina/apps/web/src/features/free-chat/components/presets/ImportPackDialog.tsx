import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { FreeChatPack, FreeChatPackExport } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Spinner } from '@mina/ui/components/spinner'
import { toast } from 'sonner'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { freeChatClient } from '../../api/free-chat-client'

/** Shows what a pack file contains before it becomes a new pack; nothing existing is overwritten. */
export function ImportPackDialog({ data, onClose, onImported }: { data: FreeChatPackExport; onClose(): void; onImported(pack: FreeChatPack): Promise<void> }) {
  const m = useMessages()
  const preview = useQuery({ queryKey: ['free-chat', 'import-preview', data], queryFn: () => freeChatClient.packs.previewImport(data), retry: false })
  const [pending, setPending] = useState(false)
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
    <DialogContent closeLabel={m.common_cancel()} className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{m.free_chat_import_title()}</DialogTitle>
        <DialogDescription>{m.free_chat_import_hint()}</DialogDescription>
      </DialogHeader>
      {preview.isLoading ? <Spinner className="size-4 text-muted-foreground" /> : null}
      {preview.error ? <p className="text-sm text-destructive" role="alert">{getErrorMessage(preview.error, m.free_chat_import_invalid())}</p> : null}
      {preview.data ? <div className="grid gap-3">
        <p className="text-sm">{m.free_chat_import_name({ name: preview.data.finalName })}</p>
        {preview.data.finalName !== preview.data.name ? <p className="text-xs text-muted-foreground">{m.free_chat_import_renamed()}</p> : null}
        <ul className="grid max-h-64 gap-px overflow-y-auto rounded-md bg-muted p-1">
          {preview.data.presets.map((preset, index) => <li key={index} className="flex items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-sm">
            <span className="truncate">{preset.name}</span>
            <span className="flex-none text-xs text-muted-foreground tabular-nums">{m.free_chat_chars({ count: preset.systemChars })}</span>
          </li>)}
        </ul>
      </div> : null}
      <DialogFooter>
        <Button variant="ghost" disabled={pending} onClick={onClose}>{m.common_cancel()}</Button>
        <Button disabled={pending || !preview.data} onClick={() => {
          setPending(true)
          void freeChatClient.packs.import(data).then(onImported).then(() => toast.success(m.free_chat_import_done()))
            .catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed()))).finally(() => setPending(false))
        }}>{m.free_chat_import_action({ count: preview.data?.presets.length ?? 0 })}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
