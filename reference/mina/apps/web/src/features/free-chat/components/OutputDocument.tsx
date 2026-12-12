import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, AtSign, Check, ChevronDown, Copy, Crosshair, Download, MessagesSquare, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { formatRelativeTime } from '@mina/i18n'
import type { FreeChatOutputSummary } from '@mina/contracts/modules/free-chat'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { Spinner } from '@mina/ui/components/spinner'
import { Textarea } from '@mina/ui/components/textarea'
import { toast } from 'sonner'

import { useI18n, useMessages } from '../../../app/i18n-provider'
import type { WebMessages } from '../../../lib/i18n-messages'
import { getErrorMessage } from '../../../lib/http'
import { ChatMarkdown } from '../../chat-core/components/ChatMarkdown'
import { copyTextToClipboard } from '../../chat-core/domain/clipboard'
import { freeChatClient } from '../api/free-chat-client'
import { freeChatKeys } from '../api/free-chat-keys'
import { laneTitle } from '../domain/lane-label'
import { useConversationController } from './conversation-context'

export const originLabel = (origin: NonNullable<FreeChatOutputSummary['origin']>, m: WebMessages): string =>
  origin.available ? m.free_chat_output_from({ conversation: origin.conversationTitle ?? m.free_chat_untitled() }) : m.free_chat_output_from_deleted()

const copyText = (text: string, m: WebMessages) =>
  void copyTextToClipboard(text).then(() => toast.success(m.free_chat_copied())).catch(() => toast.error(m.free_chat_action_failed()))

/**
 * One output of this conversation as a document: read it, reference it, step through its kept
 * revisions, or edit it in place — the title and text become fields where they stood.
 */
export function OutputDocument({ outputId, onBack }: { outputId: string; onBack(): void }) {
  const m = useMessages()
  const { locale } = useI18n()
  const c = useConversationController()
  const client = useQueryClient()
  const navigate = useNavigate()
  const output = useQuery({ queryKey: freeChatKeys.output(c.id, outputId), queryFn: () => freeChatClient.outputs.get(c.id, outputId), retry: false })
  const revisions = useQuery({ queryKey: [...freeChatKeys.output(c.id, outputId), 'revisions'], queryFn: () => freeChatClient.outputs.revisions(c.id, outputId), enabled: Boolean(output.data) })
  const [viewing, setViewing] = useState<number>()
  const revision = useQuery({
    queryKey: [...freeChatKeys.output(c.id, outputId), 'revision', viewing],
    queryFn: () => freeChatClient.outputs.revision(c.id, outputId, viewing!),
    enabled: viewing !== undefined,
  })
  const [draft, setDraft] = useState<{ name: string; content: string }>()
  const [pending, setPending] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const item = output.data
  const dirty = Boolean(item && draft && (draft.name.trim() !== item.name || draft.content !== item.content))
  const canSave = Boolean(draft && dirty && draft.name.trim() && draft.content.trim()) && !pending

  const refresh = async () => {
    await Promise.all([client.invalidateQueries({ queryKey: freeChatKeys.output(c.id, outputId) }), client.invalidateQueries({ queryKey: freeChatKeys.conversation(c.id) })])
  }
  const save = async () => {
    if (!item || !draft || !canSave) return
    setPending(true)
    try {
      await freeChatClient.outputs.update(c.id, outputId, { ...(draft.name.trim() !== item.name ? { name: draft.name.trim() } : {}), ...(draft.content !== item.content ? { content: draft.content } : {}) })
      await refresh()
      setDraft(undefined)
    } catch (error) { toast.error(getErrorMessage(error, m.free_chat_action_failed())) } finally { setPending(false) }
  }
  const remove = async () => {
    setPending(true)
    try { await freeChatClient.outputs.remove(c.id, outputId); await refresh(); setDeleting(false); onBack(); toast.success(m.free_chat_output_deleted()) }
    catch (error) { toast.error(getErrorMessage(error, m.free_chat_action_failed())) } finally { setPending(false) }
  }
  const download = () => {
    if (!item) return
    const url = URL.createObjectURL(new Blob([item.content], { type: 'text/markdown;charset=utf-8' }))
    const link = Object.assign(document.createElement('a'), { href: url, download: `${item.name}.md` })
    link.click()
    URL.revokeObjectURL(url)
  }
  // ⌘S saves; Esc leaves an untouched edit, and never closes the card over unsaved text.
  const onEditorKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save() }
    if (event.key === 'Escape') { event.preventDefault(); if (!dirty) setDraft(undefined) }
  }
  const shown = viewing === undefined ? item?.content ?? '' : revision.data?.content ?? ''
  const lane = item ? c.laneById(item.sourceLaneId) : undefined

  if (output.isLoading) return <div className="grid flex-1 place-items-center"><Spinner className="size-4 text-muted-foreground" /></div>
  if (!item) return <p className="p-5 text-sm text-muted-foreground">{m.free_chat_output_missing()}</p>

  if (draft) return <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onEditorKeyDown}>
    <DocumentToolbar>
      <span className="text-xs font-medium text-foreground-secondary">{m.free_chat_output_editing()}</span>
      <span className="min-w-0 truncate text-xs text-muted-foreground max-sm:hidden">· {m.free_chat_output_save_hint()}</span>
      <span className="ml-auto flex flex-none items-center gap-1">
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => setDraft(undefined)}>{m.common_cancel()}</Button>
        <Button size="sm" disabled={!canSave} onClick={() => void save()}>{pending ? <Spinner className="size-3.5" /> : null}{m.common_save()}</Button>
      </span>
    </DocumentToolbar>
    <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 px-4 pt-3 pb-4">
      <Input value={draft.name} maxLength={60} aria-label={m.free_chat_output_name()} onChange={event => setDraft({ ...draft, name: event.target.value })}
        className="h-11 px-2 text-xl font-semibold tracking-tight" />
      <Textarea autoFocus value={draft.content} aria-label={m.free_chat_output_content()} onChange={event => setDraft({ ...draft, content: event.target.value })}
        className="h-full min-h-0 resize-none overflow-y-auto bg-sidebar px-3 py-2.5 text-sm leading-7 [field-sizing:fixed]" />
    </div>
  </div>

  const versions = revisions.data ?? []
  return <div className="flex min-h-0 flex-1 flex-col">
    <DocumentToolbar>
      <Button size="sm" onClick={() => { c.reference(item); c.closeOutputs() }}><AtSign />{m.free_chat_reference()}</Button>
      <IconAction label={m.free_chat_copy()} disabled={viewing !== undefined && !revision.isSuccess} onClick={() => copyText(shown, m)}><Copy /></IconAction>
      {viewing === undefined ? <IconAction label={m.free_chat_edit()} onClick={() => setDraft({ name: item.name, content: item.content })}><Pencil /></IconAction> : null}
      <span className="ml-auto flex flex-none items-center gap-0.5">
        {versions.length > 1 ? <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" aria-label={m.free_chat_output_version_pick()} className="gap-1 px-2 font-normal text-muted-foreground tabular-nums">
              {m.free_chat_output_version({ revision: viewing ?? item.revision })}<ChevronDown className="size-3 opacity-70" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {versions.map(entry => <DropdownMenuItem key={entry.revision} onSelect={() => setViewing(entry.revision === item.revision ? undefined : entry.revision)}>
              <span className="w-4 flex-none">{(viewing ?? item.revision) === entry.revision ? <Check /> : null}</span>
              <span className="flex-1 tabular-nums">{m.free_chat_output_version({ revision: entry.revision })}{entry.revision === item.revision ? ` · ${m.free_chat_output_current()}` : ''}</span>
              <span className="text-xs text-muted-foreground">{formatRelativeTime(entry.createdAt, locale)}</span>
            </DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu> : <span className="px-2 text-xs text-muted-foreground tabular-nums">{m.free_chat_output_version({ revision: item.revision })}</span>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button aria-label={m.free_chat_more()} size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-foreground"><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            {item.sourceMessageId ? <DropdownMenuItem onSelect={() => { c.closeOutputs(); c.jumpTo(item.sourceMessageId!) }}><Crosshair />{m.free_chat_output_locate()}</DropdownMenuItem> : null}
            {item.origin?.available ? <DropdownMenuItem onSelect={() => { c.closeOutputs(); void navigate({ to: '/chat/$conversationId', params: { conversationId: item.origin!.conversationId } }) }}>
              <MessagesSquare />{m.free_chat_output_open_origin()}
            </DropdownMenuItem> : null}
            <DropdownMenuItem onSelect={download}><Download />{m.free_chat_output_download()}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}><Trash2 />{m.free_chat_delete()}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </DocumentToolbar>
    <DocumentBody title={item.name} meta={[m.free_chat_chars({ count: item.charCount }), formatRelativeTime(item.updatedAt, locale),
      item.origin ? originLabel(item.origin, m) : lane ? laneTitle(lane, m.free_chat_lane_word()) : undefined]}>
      {viewing !== undefined ? <p className="mb-5 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-muted px-3 py-2 text-xs text-foreground-secondary">
        {m.free_chat_output_viewing_revision({ revision: viewing })}
        <Button size="xs" variant="link" className="h-auto p-0 text-xs" onClick={() => setViewing(undefined)}>{m.free_chat_output_back_current()}</Button>
      </p> : null}
      {viewing !== undefined && revision.isPending ? <Spinner className="size-4 text-muted-foreground" /> : null}
      {revision.error ? <div role="alert" className="grid justify-items-start gap-2"><p className="text-sm text-muted-foreground">{m.free_chat_action_failed()}</p><Button variant="outline" size="sm" onClick={() => void revision.refetch()}>{m.free_chat_retry()}</Button></div>
        : <ChatMarkdown text={shown} className="gap-4" />}
    </DocumentBody>
    <AlertDialog open={deleting} onOpenChange={value => { if (!pending) setDeleting(value) }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{m.free_chat_output_delete_title({ name: item.name })}</AlertDialogTitle><AlertDialogDescription>{m.free_chat_output_delete_hint()}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel disabled={pending}>{m.common_cancel()}</AlertDialogCancel><Button variant="destructive" disabled={pending} onClick={() => void remove()}>{m.free_chat_delete()}</Button></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

/** Another conversation's output, read only: edits belong to the conversation it lives in. */
export function OtherOutputDocument({ outputId }: { outputId: string }) {
  const m = useMessages()
  const c = useConversationController()
  const output = useQuery({ queryKey: freeChatKeys.accountOutput(outputId), queryFn: () => freeChatClient.outputs.getAccount(outputId), retry: false })
  const item = output.data
  if (output.isLoading) return <div className="grid flex-1 place-items-center"><Spinner className="size-4 text-muted-foreground" /></div>
  if (!item) return <p className="p-5 text-sm text-muted-foreground">{m.free_chat_output_missing()}</p>
  const conversationTitle = item.conversationTitle ?? m.free_chat_untitled()
  return <div className="flex min-h-0 flex-1 flex-col">
    <DocumentToolbar>
      <Button size="sm" onClick={() => { c.reference({ ...item, conversationTitle }); c.closeOutputs() }}><AtSign />{m.free_chat_reference()}</Button>
      <IconAction label={m.free_chat_copy()} onClick={() => copyText(item.content, m)}><Copy /></IconAction>
      <Button size="sm" asChild variant="ghost" className="ml-auto font-normal text-muted-foreground hover:text-foreground">
        <Link to="/chat/$conversationId" params={{ conversationId: item.conversationId }} onClick={() => c.closeOutputs()}><ArrowUpRight />{m.free_chat_output_open_conversation()}</Link>
      </Button>
    </DocumentToolbar>
    <DocumentBody title={item.name} meta={[m.free_chat_chars({ count: item.charCount }), m.free_chat_output_from({ conversation: conversationTitle })]}>
      <ChatMarkdown text={item.content} className="gap-4" />
    </DocumentBody>
  </div>
}

function DocumentToolbar({ children }: { children: ReactNode }) {
  return <div className="flex h-11 flex-none items-center gap-1 px-3">{children}</div>
}

/** The reading surface: a 20px title, one quiet line of facts, then the text at 14/28. */
function DocumentBody({ title, meta, children }: { title: string; meta: Array<string | undefined>; children: ReactNode }) {
  return <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-4 pb-12 sm:px-8">
    <h3 className="text-xl leading-8 font-semibold tracking-tight break-words">{title}</h3>
    <p className="mt-1 mb-6 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs leading-5 text-muted-foreground tabular-nums">
      {meta.filter(Boolean).map((part, index) => <span key={index} className="min-w-0 truncate">{index ? '· ' : ''}{part}</span>)}
    </p>
    {children}
  </div>
}

function IconAction({ label, onClick, disabled = false, children }: { label: string; onClick(): void; disabled?: boolean; children: ReactNode }) {
  return <HoverTooltip label={label} side="bottom">
    <Button aria-label={label} size="icon-sm" variant="ghost" disabled={disabled} className="text-muted-foreground hover:text-foreground" onClick={onClick}>{children}</Button>
  </HoverTooltip>
}
