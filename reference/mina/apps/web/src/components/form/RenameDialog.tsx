import { useState } from 'react'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { useDialogReturnFocus } from '../../hooks/use-dialog-return-focus'
import { useMessages } from '../../app/i18n-provider'
import { getErrorMessage } from '../../lib/http'

/** Mount with a resource key so each opening starts with its current name. */
export function RenameDialog({ name: initialName, maxLength, title, placeholder, submitLabel, onClose, onSave }: {
  name: string
  maxLength: number
  /** Defaults to "Rename"; naming something new passes its own. */
  title?: string | undefined
  placeholder?: string | undefined
  submitLabel?: string | undefined
  onClose(): void
  onSave(name: string): Promise<unknown>
}) {
  const onCloseAutoFocus = useDialogReturnFocus()
  const m = useMessages()
  const [name, setName] = useState(initialName)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>()
  const submit = async () => {
    if (pending || !name.trim()) return
    if (name.trim() === initialName) { onClose(); return }
    setPending(true)
    setError(undefined)
    try { await onSave(name.trim()); onClose() }
    catch (cause) { setError(cause) }
    finally { setPending(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
    <DialogContent onCloseAutoFocus={onCloseAutoFocus} aria-describedby={undefined} closeLabel={m.common_cancel()} className="sm:max-w-sm">
      <DialogHeader><DialogTitle>{title ?? m.common_rename()}</DialogTitle></DialogHeader>
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void submit() }}>
        <Input autoFocus aria-label={m.common_name()} value={name} maxLength={maxLength} disabled={pending} {...(placeholder ? { placeholder } : {})}
          onFocus={event => event.currentTarget.select()} onChange={event => setName(event.target.value)} />
        {error ? <p role="alert" className="text-xs text-destructive">{getErrorMessage(error, m.common_save_failed())}</p> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>{m.common_cancel()}</Button>
          <Button type="submit" disabled={pending || !name.trim()}>{submitLabel ?? m.common_save()}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
