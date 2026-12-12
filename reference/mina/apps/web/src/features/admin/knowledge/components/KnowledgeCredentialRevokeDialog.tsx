import { useState } from 'react'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import type { KnowledgeModelProfileDetail, KnowledgeModelProfileVersion } from '@mina/contracts/modules/knowledge'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField } from './KnowledgeShared'

export function KnowledgeCredentialRevokeDialog({ profile, version, close }: { profile: KnowledgeModelProfileDetail; version: KnowledgeModelProfileVersion; close(): void }) {
  const m = useMessages(), [reason, setReason] = useState('')
  const mutation = useKnowledgeMutation(() => knowledgeApi.revokeModelCredential(profile.id, { expectedRevision: profile.revision, bindingVersionId: version.bindingVersionId, reason }))
  return <Dialog open onOpenChange={open => { if (!open && !mutation.isPending) close() }}><DialogContent><DialogHeader><DialogTitle>{m.knowledge_model_revoke()}</DialogTitle><DialogDescription>{m.knowledge_model_revoke_hint()}</DialogDescription></DialogHeader><p className="m-0 break-words text-sm">{version.model} · {new Date(version.createdAt).toLocaleString()}</p><KnowledgeError error={mutation.error} /><KnowledgeField label={m.knowledge_reason()}><Textarea required maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} /></KnowledgeField><div className="flex justify-end gap-2"><Button variant="outline" disabled={mutation.isPending} onClick={close}>{m.knowledge_cancel()}</Button><Button disabled={!reason.trim() || mutation.isPending || Boolean(mutation.error)} onClick={() => mutation.mutate(undefined, { onSuccess: close })}>{m.knowledge_model_revoke()}</Button></div></DialogContent></Dialog>
}
