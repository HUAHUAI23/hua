import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { HelpArea, HelpLocale, HelpUserPart } from '@mina/contracts/modules/product-help'
import { formatDate } from '@mina/i18n'
import { ArrowUp, EyeOff, History, ImagePlus, MoreHorizontal, Plus, Square, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { LanguageModelSwitcher } from '../../language-models/components/LanguageModelSwitcher'
import { uploadMediaObject } from '../../workflow-canvas/api/media-mutations'
import {
  deleteHelpConversation, getHelpBootstrap, getHelpConversation, helpKeys, listHelpConversations, updateHelpConversation,
} from '../api/help.client'
import { useHelpStore } from '../hooks/help-store'
import { useHelpTurn } from '../hooks/use-help-turn'
import { HelpConversationMessages, HelpUnavailableNotice } from './HelpMessageView'

const MAX_IMAGES = 8
/** Sources and destinations become chips once the answer is saved; while it streams their marks stay out of sight. */
export const withoutMarks = (text: string) => text.replace(/\[\[(?:source|go):[^\]]*\]\]/g, '').replace(/\[\[[^\]]*$/, '')

interface Attachment { id: string; previewUrl: string; uploading: boolean; mediaObjectId?: string }

export function HelpCard({ area, routeId, autoFocus, onClose, onHide }: {
  area: HelpArea
  routeId: string
  /** Opened on purpose (a click or the shortcut): the input takes focus. Opened by pointing, it does not. */
  autoFocus: boolean
  onClose(): void
  onHide(): void
}) {
  const { messages: m, locale } = useI18n()
  const helpLocale = locale as HelpLocale
  const queryClient = useQueryClient()
  const { view, setView, conversationId, select, model, setModel, error, setError } = useHelpStore()
  const bootstrap = useQuery({ queryKey: helpKeys.bootstrap(area, helpLocale), queryFn: () => getHelpBootstrap(area, helpLocale) })
  const conversation = useQuery({ queryKey: helpKeys.conversation(conversationId ?? ''), queryFn: () => getHelpConversation(conversationId!), enabled: Boolean(conversationId) })
  const history = useQuery({ queryKey: helpKeys.conversations(), queryFn: listHelpConversations, enabled: view === 'history' })
  const { live, send, stop } = useHelpTurn()
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const messages = conversation.data?.messages ?? []
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }) }, [messages.length, live?.text, live?.activities.length])
  useEffect(() => { if (view === 'chat' && autoFocus) inputRef.current?.focus() }, [view, conversationId, autoFocus])
  useEffect(() => () => { for (const item of attachments) URL.revokeObjectURL(item.previewUrl) }, [])

  const switchModel = useMutation({
    mutationFn: async (next: string | null) => {
      if (!conversationId) { setModel(next ?? undefined); return }
      await updateHelpConversation(conversationId, { model: next })
      await queryClient.invalidateQueries({ queryKey: helpKeys.conversation(conversationId) })
    },
    onError: failure => toast.error(getErrorMessage(failure)),
  })
  const remove = useMutation({
    mutationFn: deleteHelpConversation,
    onSuccess: async (_, id) => {
      if (id === conversationId) select(undefined)
      await queryClient.invalidateQueries({ queryKey: helpKeys.conversations() })
    },
    onError: failure => toast.error(getErrorMessage(failure)),
  })

  const attach = (files: File[]) => {
    const images = files.filter(file => file.type.startsWith('image/')).slice(0, MAX_IMAGES - attachments.length)
    for (const file of images) {
      const id = crypto.randomUUID()
      setAttachments(current => [...current, { id, previewUrl: URL.createObjectURL(file), uploading: true }])
      uploadMediaObject(file, { purpose: 'chat_attachment' }).then(
        response => setAttachments(current => current.map(item => item.id === id ? { ...item, uploading: false, mediaObjectId: response.item.id } : item)),
        failure => { toast.error(getErrorMessage(failure)); setAttachments(current => current.filter(item => item.id !== id)) },
      )
    }
  }
  const onPaste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files].filter(file => file.type.startsWith('image/'))
    if (!files.length) return
    event.preventDefault()
    attach(files)
  }

  const busy = Boolean(live && !live.error)
  const uploading = attachments.some(item => item.uploading)
  const submit = (question = text) => {
    const trimmed = question.trim()
    if ((!trimmed && !attachments.length) || busy || uploading) return
    const parts: HelpUserPart[] = [
      ...attachments.flatMap(item => item.mediaObjectId ? [{ type: 'image' as const, mediaObjectId: item.mediaObjectId }] : []),
      ...(trimmed ? [{ type: 'text' as const, text: trimmed }] : []),
    ]
    for (const item of attachments) URL.revokeObjectURL(item.previewUrl)
    setAttachments([])
    setText('')
    void send(parts, {
      area, routeId, locale: helpLocale,
      ...(error ? { errorCode: error.code, ...(error.message ? { errorMessage: error.message } : {}) } : {}),
    })
  }

  const answering = bootstrap.data?.answering
  const empty = !conversationId && !live
  const currentModel = conversation.data?.conversation.model ?? model

  return <div role="dialog" aria-label={m.help_title()} className="flex h-full min-h-0 flex-col">
    <header className="flex items-center gap-1 border-b border-border-subtle px-3 py-2">
      <span className="mr-auto truncate text-sm font-medium">{view === 'history' ? m.help_history() : conversation.data?.conversation.title ?? m.help_title()}</span>
      {answering?.mode === 'agent' && view === 'chat'
        ? <LanguageModelSwitcher use="canvas" value={currentModel} disabled={busy || switchModel.isPending} onChange={next => switchModel.mutate(next)} />
        : null}
      <Button size="icon-sm" variant="ghost" aria-label={m.help_new_conversation()} onClick={() => select(undefined)} disabled={busy}><Plus /></Button>
      <Button size="icon-sm" variant="ghost" aria-label={m.help_history()} aria-pressed={view === 'history'} onClick={() => setView(view === 'history' ? 'chat' : 'history')}><History /></Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={m.help_more()}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={onHide}><EyeOff />{m.help_hide()}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button size="icon-sm" variant="ghost" aria-label={m.help_close()} onClick={onClose}><X /></Button>
    </header>

    {view === 'history' ? <div className="min-h-0 flex-1 overflow-y-auto p-2">
      {history.data?.length === 0 ? <p className="m-0 p-4 text-center text-sm text-muted-foreground">{m.help_history_empty()}</p> : null}
      {history.data?.map(item => <div key={item.id} className={cn('group flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent', item.id === conversationId && 'bg-accent')}>
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => select(item.id)}>
          <span className="block truncate text-sm">{item.title}</span>
          <span className="block text-xs text-muted-foreground">{formatDate(item.updatedAt, locale)}</span>
        </button>
        <Button size="icon-xs" variant="ghost" aria-label={m.help_delete_conversation()} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() => remove.mutate(item.id)}><Trash2 /></Button>
      </div>)}
    </div> : <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <div className="grid gap-4">
        {answering?.mode === 'search' ? <HelpUnavailableNotice code={answering.unavailable.code} message={answering.unavailable.message} /> : null}
        {empty ? <div className="grid gap-1.5">
          {(bootstrap.data?.suggestions ?? []).map(suggestion => <button key={suggestion} type="button" onClick={() => submit(suggestion)}
            className="rounded-md border border-border-subtle px-2.5 py-1.5 text-left text-sm text-foreground-secondary hover:bg-accent hover:text-foreground">{suggestion}</button>)}
        </div> : null}
        <HelpConversationMessages messages={messages} live={live ? { ...live, text: withoutMarks(live.text) } : undefined}
          onRated={() => void queryClient.invalidateQueries({ queryKey: helpKeys.conversation(conversationId ?? '') })} />
        <div ref={endRef} />
      </div>
    </div>}

    {view === 'chat' ? <footer className="grid gap-1.5 border-t border-border-subtle p-2">
      {error ? <div className="flex items-center gap-1.5 rounded-sm bg-accent px-2 py-1 text-xs text-foreground-secondary">
        <span className="min-w-0 flex-1 truncate" title={error.message ?? error.code}>{m.help_about_error({ error: error.message ?? error.code })}</span>
        <Button size="icon-xs" variant="ghost" aria-label={m.help_remove_error()} onClick={() => setError(undefined)}><X /></Button>
      </div> : null}
      {attachments.length ? <div className="flex flex-wrap gap-1">
        {attachments.map(item => <span key={item.id} className="relative size-12 overflow-hidden rounded-sm bg-accent">
          <img alt="" src={item.previewUrl} className={cn('size-full object-cover', item.uploading && 'opacity-50')} />
          <button type="button" aria-label={m.help_remove_image()} className="absolute right-0 top-0 rounded-bl-sm bg-background/80 p-0.5"
            onClick={() => { URL.revokeObjectURL(item.previewUrl); setAttachments(current => current.filter(entry => entry.id !== item.id)) }}><X className="size-3" /></button>
        </span>)}
      </div> : null}
      <div className="flex items-end gap-1">
        <Textarea ref={inputRef} value={text} rows={1} placeholder={m.help_placeholder()} onPaste={onPaste}
          className="max-h-40 min-h-9 flex-1 resize-none text-sm"
          onChange={event => setText(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit() } }} />
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={event => { attach([...event.target.files ?? []]); event.target.value = '' }} />
        <Button size="icon-sm" variant="ghost" aria-label={m.help_attach_image()} disabled={attachments.length >= MAX_IMAGES} onClick={() => fileRef.current?.click()}><ImagePlus /></Button>
        {busy
          ? <Button size="icon-sm" variant="outline" aria-label={m.help_stop()} onClick={() => void stop()}><Square /></Button>
          : <Button size="icon-sm" aria-label={m.help_send()} disabled={(!text.trim() && !attachments.length) || uploading} onClick={() => submit()}><ArrowUp /></Button>}
      </div>
    </footer> : null}
  </div>
}

