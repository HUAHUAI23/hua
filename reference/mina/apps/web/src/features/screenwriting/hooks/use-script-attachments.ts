import * as uiMessages from '@mina/i18n/messages'
import { useRef, useState } from 'react'
import type { ScriptAttachment } from '@mina/contracts/modules/screenwriting'
import { DOCUMENT_MAX_BYTES, DOCUMENT_TOTAL_TEXT } from '@mina/contracts/modules/media/document-text'
import { uploadMediaObject } from '../../workflow-canvas/api/media-mutations'
import { screenwritingClient } from '../api/screenwriting.client'
import { getErrorMessage } from '../../../lib/http'

export interface ScriptDraftAttachment {
  id: string
  name: string
  file?: File
  mediaObjectId?: string
  status: 'uploading' | 'parsing' | 'ready' | 'error'
  attachment?: ScriptAttachment
  error?: string
  failureStage?: 'upload' | 'parse' | undefined
}

export function useScriptAttachments(scriptId: string, zh: boolean) {
  const [items, setItems] = useState<ScriptDraftAttachment[]>([])
  const current = useRef(items)
  const update = (next: ScriptDraftAttachment[]) => { current.current = next; setItems(next) }
  const [error, setError] = useState('')
  const patch = (id: string, value: Partial<ScriptDraftAttachment>) => update(current.current.map(item => item.id === id ? { ...item, ...value } : item))
  const upload = async (item: ScriptDraftAttachment) => {
    let failureStage: 'upload' | 'parse' = item.mediaObjectId ? 'parse' : 'upload'
    patch(item.id, { status: item.mediaObjectId ? 'parsing' : 'uploading', error: '', failureStage: undefined })
    try {
      const mediaObjectId = item.mediaObjectId ?? (await uploadMediaObject(item.file!, { purpose: 'chat_attachment', retention: 'project_scoped' })).item.id
      if (!current.current.some(value => value.id === item.id)) return
      patch(item.id, { mediaObjectId, status: 'parsing' })
      failureStage = 'parse'
      const result = await screenwritingClient.attachments.prepare(scriptId, [{ mediaObjectId, name: item.name }])
      patch(item.id, { status: 'ready', attachment: result.items[0]! })
    } catch (error) { patch(item.id, { status: 'error', error: getErrorMessage(error), failureStage }) }
  }
  const add = (files: File[]) => {
    setError('')
    if (files.length + current.current.length > 6) { setError(uiMessages.ui_attach_up_to_6_files_per_message({}, { locale: zh ? "zh-Hans" : "en" })); return }
    if (files.some(file => file.size > DOCUMENT_MAX_BYTES)) { setError(uiMessages.ui_each_attachment_must_be_8_mb_or_smaller({}, { locale: zh ? "zh-Hans" : "en" })); return }
    const next = files.map(file => ({ id: crypto.randomUUID(), name: file.name, file, status: 'uploading' as const }))
    update([...current.current, ...next])
    for (const item of next) void upload(item)
  }
  const tooLarge = items.reduce((sum, item) => sum + (item.attachment?.textRef?.characters ?? item.attachment?.text?.length ?? 0), 0) > DOCUMENT_TOTAL_TEXT
  return { items, error: error || (tooLarge ? (uiMessages.ui_attachment_text_exceeds_200_000_characters_remove_some_files_2({}, { locale: zh ? "zh-Hans" : "en" })) : ''), add, retry: upload,
    remove: (id: string) => update(current.current.filter(item => item.id !== id)),
    clear: () => { update([]); setError('') },
    replace: (attachments: ScriptAttachment[]) => update(attachments.map(attachment => ({ id: attachment.mediaObjectId, name: attachment.name, mediaObjectId: attachment.mediaObjectId, status: 'ready', attachment }))),
    ready: items.flatMap(item => item.status === 'ready' && item.attachment ? [item.attachment] : []),
    pending: tooLarge || items.some(item => item.status !== 'ready'),
  }
}
