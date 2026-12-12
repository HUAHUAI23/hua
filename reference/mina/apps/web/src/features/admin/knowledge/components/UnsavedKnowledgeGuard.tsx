import { useBlocker } from '@tanstack/react-router'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { useMessages } from '../../../../app/i18n-provider'

export function UnsavedKnowledgeGuard({ dirty, save, closing, discard, stay, discardOnNavigation, description }: { dirty: boolean; save?: () => Promise<boolean>; closing: boolean; discard(): void; stay(): void; discardOnNavigation?(): void; description?: string }) {
  const m = useMessages()
  const blocker = useBlocker({ shouldBlockFn: () => dirty, enableBeforeUnload: dirty, withResolver: true })
  const blocked = blocker.status === 'blocked'
  const resume = () => { if (blocked) blocker.proceed(); else discard() }
  const discardAndResume = () => { if (blocked) { discardOnNavigation?.(); blocker.proceed() } else discard() }
  const cancel = () => { if (blocked) blocker.reset(); else stay() }
  return <Dialog open={blocked || closing} onOpenChange={open => { if (!open) cancel() }}><DialogContent><DialogHeader><DialogTitle>{m.knowledge_unsaved_title()}</DialogTitle><DialogDescription>{description ?? m.knowledge_unsaved_description()}</DialogDescription></DialogHeader>
    <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" onClick={cancel}>{m.knowledge_stay()}</Button><Button variant="outline" onClick={discardAndResume}>{m.knowledge_discard()}</Button>{save ? <Button onClick={() => { void save().then(saved => { if (saved) resume() }) }}>{m.knowledge_save_leave()}</Button> : null}</div>
  </DialogContent></Dialog>
}
