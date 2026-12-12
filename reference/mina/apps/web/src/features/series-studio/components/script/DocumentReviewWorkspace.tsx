import * as uiMessages from '@mina/i18n/messages'
import { SelectField } from '@mina/ui/components/select-field'
import { useEffect, useState } from 'react'
import { History, Loader2 } from 'lucide-react'
import { Streamdown } from 'streamdown'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  ApplyStoryDocumentProposalResponse,
  StoryDocument,
  StoryDocumentHistoryResponse,
} from '@mina/contracts/modules/series/story-document'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { useI18n } from '../../../../app/i18n-provider'
import { agentMarkdownSecurityProps } from '../../../chat-core/domain/agent-markdown-security'
import {
  applyStoryDocumentProposal,
  decideStoryDocumentProposal,
  getStoryDocumentDiff,
  getStoryDocumentProposal,
  getStoryDocumentVersion,
  listStoryDocumentHistory,
  rejectStoryDocumentProposal,
  restoreStoryDocument,
} from '../../api/story-documents.client'
import { refreshStudioExceptBodies, studioKeys } from '../../api/studio-keys'
import { computeDocumentDiffClient } from '../../../documents/domain/document-diff-client'
import { useDocumentReviewStore } from '../../store/document-review'
import { DocumentDiffViewer } from '../../../documents/components/DocumentDiffViewer'

type ReviewDocument = Pick<StoryDocument, 'content' | 'docType' | 'format' | 'id' | 'title' | 'version'> & Partial<Pick<StoryDocument, 'scope'>>
type ReviewTab = 'source' | 'changes' | 'history'

const copyFor = (locale: string) => ({
    apply: uiMessages.ui_save_merged_result({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), applyPending: uiMessages.ui_resolve_this_update({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), changes: uiMessages.ui_view_changes({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), discard: uiMessages.ui_keep_current_document({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), edit: uiMessages.ui_view_document({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    autoSaved: uiMessages.ui_ai_changes_are_applied_automatically_inspect_differences_here_or({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    current: uiMessages.ui_current_version({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), failed: uiMessages.ui_this_operation_failed_please_retry({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), loading: uiMessages.ui_loading_version({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), from: uiMessages.ui_before_version({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), to: uiMessages.ui_after_version({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    actor: (value: string) => value === 'human' ? uiMessages.admin_blacklist_table_user({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }) : value === 'ai' ? 'AI' : uiMessages.script_workbench_actor_system({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    changeKind: (value: string) => ({ ai: uiMessages.ui_change_ai({}, { locale: locale.startsWith('zh') ? 'zh-Hans' : 'en' }), created: uiMessages.ui_change_created({}, { locale: locale.startsWith('zh') ? 'zh-Hans' : 'en' }), manual: uiMessages.ui_change_manual({}, { locale: locale.startsWith('zh') ? 'zh-Hans' : 'en' }), merge: uiMessages.ui_change_merge({}, { locale: locale.startsWith('zh') ? 'zh-Hans' : 'en' }), projection: uiMessages.ui_change_projection({}, { locale: locale.startsWith('zh') ? 'zh-Hans' : 'en' }), restore: uiMessages.ui_change_restore({}, { locale: locale.startsWith('zh') ? 'zh-Hans' : 'en' }), selection: uiMessages.ui_change_selection({}, { locale: locale.startsWith('zh') ? 'zh-Hans' : 'en' }) } as Record<string, string>)[value] ?? value,
    conflict: uiMessages.ui_the_current_document_overlaps_the_ai_changes_choose_a({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    emptyVersion: uiMessages.script_review_empty_text({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), history: uiMessages.script_workbench_history({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), keepCurrent: uiMessages.script_authoring_keep_current({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), loadOlder: uiMessages.ui_load_older_versions({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), merge: uiMessages.ui_merge_and_edit({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    preview: uiMessages.ui_markdown_preview({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), raw: uiMessages.ui_source({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), restore: uiMessages.ui_restore_this_version({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    title: uiMessages.script_workbench_review_title({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), unsaved: uiMessages.ui_you_have_an_unsaved_draft_continuing_will_reload_the({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), useAi: uiMessages.ui_use_ai({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    savedVersions: uiMessages.ui_saved_versions({}, { locale: locale.startsWith('zh') ? 'zh-Hans' : 'en' }), invalidVersionRange: uiMessages.script_review_invalid_version_range({}, { locale: locale.startsWith('zh') ? 'zh-Hans' : 'en' })
})

export function DocumentReviewWorkspace({ document, hasUnsavedDraft = false, readOnly = false }: {
  document: ReviewDocument
  hasUnsavedDraft?: boolean
  readOnly?: boolean
}) {
  const { locale } = useI18n()
  const copy = copyFor(locale)
  const queryClient = useQueryClient()
  const target = useDocumentReviewStore((state) => state.target)
  const closeTarget = useDocumentReviewStore((state) => state.close)
  const [localOpen, setLocalOpen] = useState(false)
  const externalOpen = target?.documentId === document.id
  const open = localOpen || externalOpen
  const [tab, setTab] = useState<ReviewTab>('history')
  const [fromVersion, setFromVersion] = useState(Math.max(0, document.version - 1))
  const [toVersion, setToVersion] = useState(document.version)
  const [sourceVersion, setSourceVersion] = useState(document.version)
  const [preview, setPreview] = useState(false)
  const [conflict, setConflict] = useState<Extract<ApplyStoryDocumentProposalResponse, { outcome: 'conflict' }>>()
  const [resolution, setResolution] = useState('')
  const proposalId = externalOpen ? target?.proposalId : undefined

  useEffect(() => {
    if (!externalOpen) return
    setTab(proposalId || target?.view === 'changes' ? 'changes' : target?.view === 'document' ? 'source' : 'history')
    const viewedVersion = target?.toVersion ?? document.version
    // Reading an older source does not change the comparison's destination:
    // switching to changes compares that source with the current manuscript.
    const comparisonTo = target?.view === 'document' ? document.version : viewedVersion
    setSourceVersion(viewedVersion)
    setFromVersion(target?.fromVersion ?? (target?.view === 'document' && viewedVersion < comparisonTo
      ? viewedVersion : Math.max(0, comparisonTo - 1)))
    setToVersion(comparisonTo)
    setConflict(undefined)
    setResolution('')
  }, [externalOpen, target, proposalId, document.id])
  useEffect(() => {
    if (!open) {
      setFromVersion(Math.max(0, document.version - 1))
      setToVersion(document.version)
      setSourceVersion(document.version)
    }
  }, [document.id, document.version, open])

  const validVersionRange = fromVersion >= 0 && toVersion > fromVersion
  const viewedVersion = tab === 'source' ? sourceVersion : toVersion

  const historyQuery = useInfiniteQuery<StoryDocumentHistoryResponse>({
    enabled: open,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const cursor = typeof pageParam === 'string' ? pageParam : undefined
      return listStoryDocumentHistory(document.id, cursor ? { cursor } : {})
    },
    queryKey: studioKeys.history(document.id),
  })
  const proposalQuery = useQuery({
    enabled: open && Boolean(proposalId),
    queryFn: () => getStoryDocumentProposal(document.id, proposalId ?? ''),
    queryKey: studioKeys.proposal(document.id, proposalId ?? 'none'),
  })
  const baseQuery = useQuery({
    enabled: Boolean(proposalQuery.data),
    queryFn: () => getStoryDocumentVersion(document.id, proposalQuery.data?.baseVersion ?? 1),
    queryKey: studioKeys.version(document.id, proposalQuery.data?.baseVersion ?? 1),
  })
  const proposalDiffQuery = useQuery({
    enabled: Boolean(proposalQuery.data && baseQuery.data),
    queryFn: () => computeDocumentDiffClient({
      after: proposalQuery.data?.proposedContent ?? '',
      before: baseQuery.data?.content ?? '',
      format: document.format,
      fromVersion: proposalQuery.data?.baseVersion ?? 1,
      toVersion: (proposalQuery.data?.baseVersion ?? 1) + 1,
    }),
    queryKey: [...studioKeys.proposal(document.id, proposalId ?? 'none'), 'diff'],
  })
  const versionDiffQuery = useQuery({
    enabled: open && tab === 'changes' && !proposalId && validVersionRange,
    queryFn: () => getStoryDocumentDiff(document.id, fromVersion, toVersion),
    queryKey: studioKeys.diff(document.id, fromVersion, toVersion),
  })
  const fromVersionQuery = useQuery({
    enabled: open && tab === 'changes' && !proposalId && validVersionRange && fromVersion > 0 && fromVersion !== document.version,
    queryFn: () => getStoryDocumentVersion(document.id, fromVersion),
    queryKey: studioKeys.version(document.id, fromVersion),
  })
  const selectedVersionQuery = useQuery({
    enabled: open && (tab === 'source' || (tab === 'changes' && !proposalId && validVersionRange)) && viewedVersion !== document.version,
    queryFn: () => getStoryDocumentVersion(document.id, viewedVersion),
    queryKey: studioKeys.version(document.id, viewedVersion),
  })
  const proposal = proposalQuery.data
  const diff = proposalId ? proposalDiffQuery.data : versionDiffQuery.data
  const focusHunkId = target?.hunkId ?? (target?.proposalId ? diff?.hunks[0]?.id : undefined)

  // The project's rows and this document's history and slot; other documents' bodies stay cached.
  const invalidate = async () => {
    await Promise.all([
      refreshStudioExceptBodies(queryClient),
    ])
  }
  const applyMutation = useMutation({
    mutationFn: async (resolvedContent?: string) => {
      // Legacy pending proposals and overlapping concurrent edits are the only
      // manual recovery path. Diff blocks are informational, never approval gates.
      if (resolvedContent === undefined && diff) {
        await decideStoryDocumentProposal(document.id, proposalId ?? '', Object.fromEntries(diff.hunks.map(hunk => [hunk.id, 'accepted'])))
      }
      return applyStoryDocumentProposal(document.id, proposalId ?? '', {
        expectedCurrentVersion: document.version,
        ...(resolvedContent !== undefined ? { resolvedContent } : {}),
      })
    },
    onSuccess: async (result) => {
      if (result.outcome === 'conflict') {
        setConflict(result)
        setResolution(result.proposedContent)
        return
      }
      await invalidate()
      setLocalOpen(false)
      closeTarget()
    },
    onError: () => void invalidate(),
  })
  const rejectMutation = useMutation({
    mutationFn: () => rejectStoryDocumentProposal(document.id, proposalId ?? ''),
    onSuccess: async () => {
      await invalidate()
      setLocalOpen(false)
      closeTarget()
    },
  })
  const restoreMutation = useMutation({
    mutationFn: (version: number) => restoreStoryDocument(document.id, version, document.version),
    onSuccess: async () => {
      await invalidate()
      setLocalOpen(false)
      closeTarget()
    },
  })

  const source = sourceVersion === document.version ? document.content : selectedVersionQuery.data?.content
  const beforeContent = proposalId
    ? baseQuery.data?.content
    : fromVersion === 0
      ? ''
      : fromVersion === document.version
        ? document.content
        : fromVersionQuery.data?.content
  const afterContent = proposalId
    ? proposal?.proposedContent
    : toVersion === document.version
      ? document.content
      : selectedVersionQuery.data?.content
  const versions = historyQuery.data?.pages.flatMap((page) => page.items) ?? []
  const versionNumbers = [...new Set([document.version, fromVersion, toVersion, sourceVersion, ...versions.map(commit => commit.version)])].filter(version => version > 0).sort((a, b) => b - a)
  const mutationFailed = applyMutation.isError || rejectMutation.isError || restoreMutation.isError
  const reviewable = !readOnly && (proposal?.status === 'pending' || proposal?.status === 'conflict')
  const confirmDraft = () => !hasUnsavedDraft || window.confirm(copy.unsaved)

  return (
    <>
      <Button aria-label={copy.title} onClick={() => { setLocalOpen(true); setTab('history') }} size="icon-sm" title={copy.title} variant="ghost">
        <History aria-hidden="true" />
      </Button>
      <Dialog
        onOpenChange={(next) => {
          setLocalOpen(next)
          if (!next && externalOpen) closeTarget()
        }}
        open={open}
      >
        <DialogContent aria-describedby={undefined} className="flex h-[88vh] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-6xl">
          <DialogHeader className="flex-none border-b border-border px-5 py-3">
            <DialogTitle className="flex items-center gap-2 text-base">
              {copy.title}
              <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-xs font-normal">v{tab === 'source' ? sourceVersion : toVersion}</span>
            </DialogTitle>
          </DialogHeader>
          <p className="border-b border-border bg-muted/30 px-5 py-2 text-xs leading-5 text-muted-foreground">{readOnly ? uiMessages.ui_compare_the_selected_versions_close_to_return_to_the({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }) : copy.autoSaved}</p>
          {mutationFailed ? <p className="px-5 py-2 text-xs text-destructive" role="alert">{copy.failed}</p> : null}
          <div className="flex flex-none flex-wrap items-center gap-1 border-b border-border px-3 py-2">
            {(['source', 'changes', 'history'] as const).map((item) => (
              <Button key={item} onClick={() => setTab(item)} size="sm" variant={tab === item ? 'secondary' : 'ghost'}>
                {item === 'source' ? copy.edit : item === 'changes' ? copy.changes : copy.history}
              </Button>
            ))}
            {!proposalId && tab !== 'history' ? (
              <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
                {tab === 'changes' ? <>
                  <SelectField
                    aria-label={copy.from}
                    className="rounded border border-border bg-background px-2 py-1"
                    onValueChange={(nextValue) => setFromVersion(Number(nextValue))}
                    value={String(fromVersion)}
                    options={[{ value: String(0), label: copy.emptyVersion }, ...versionNumbers.filter(version => version < toVersion).map(version => ({ value: String(version), label: <>v{version}</> }))]}
                  />
                  <span>→</span>
                </> : null}
                <SelectField
                  aria-label={tab === 'source' ? copy.savedVersions : copy.to}
                  className="rounded border border-border bg-background px-2 py-1"
                  onValueChange={(nextValue) => {
                    setSourceVersion(Number(nextValue))
                    if (tab === 'changes') setToVersion(Number(nextValue))
                  }}
                  value={String(viewedVersion)}
                  options={versionNumbers.filter(version => tab === 'source' || version > fromVersion).map(version => ({ value: String(version), label: <>v{version}</> }))}
                />
              </div>
            ) : null}
          </div>
          {tab === 'changes' ? (
            !proposalId && !validVersionRange ? <p className="p-5 text-sm text-muted-foreground" role="status">{copy.invalidVersionRange}</p>
            : proposalQuery.isError || baseQuery.isError || proposalDiffQuery.isError || versionDiffQuery.isError ? <p className="p-5 text-sm text-destructive" role="alert">{copy.failed}</p> : diff ? (
              <DocumentDiffViewer
                {...(afterContent !== undefined ? { afterContent } : {})}
                {...(beforeContent !== undefined ? { beforeContent } : {})}
                diff={diff}
                {...(focusHunkId ? { focusHunkId } : {})}
              />
            ) : <div className="grid flex-1 place-items-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
          ) : tab === 'history' ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <div className="mx-auto grid max-w-3xl gap-2">
                {historyQuery.isPending ? <p role="status" className="text-xs text-muted-foreground">{copy.loading}</p> : null}
                {historyQuery.isError ? <p role="alert" className="text-xs text-destructive">{copy.failed}</p> : null}
                {versions.map((commit) => (
                  <div
                    className={cn('flex items-center rounded-md border hover:bg-accent', toVersion === commit.version && 'border-primary/40 bg-accent')}
                    key={commit.id}
                  >
                    <button
                      className="flex min-w-0 flex-1 items-center gap-3 p-3 text-left"
                      onClick={() => { setFromVersion(Math.max(0, commit.version - 1)); setToVersion(commit.version); setSourceVersion(commit.version); setTab('changes') }}
                      type="button"
                    >
                      <span className="font-mono text-sm font-semibold">v{commit.version}</span>
                      <span className="min-w-0 flex-1 text-xs text-muted-foreground">{copy.actor(commit.actorType)} · {copy.changeKind(commit.changeKind)} · {new Date(commit.authoredAt).toLocaleString(locale)}</span>
                    </button>
                    {commit.isCurrent ? <span className="mr-3 shrink-0 text-xs text-success">{copy.current}</span> : null}
                    {!readOnly && !commit.isCurrent && document.docType !== 'master_script' ? (
                      <Button className="mr-3" disabled={restoreMutation.isPending} onClick={() => { if (confirmDraft()) restoreMutation.mutate(commit.version) }} size="xs" variant="outline">{copy.restore}</Button>
                    ) : null}
                  </div>
                ))}
                {historyQuery.hasNextPage ? (
                  <Button
                    className="justify-self-center"
                    disabled={historyQuery.isFetchingNextPage}
                    onClick={() => historyQuery.fetchNextPage()}
                    size="sm"
                    variant="ghost"
                  >
                    {historyQuery.isFetchingNextPage ? <Loader2 className="animate-spin" /> : null}
                    {copy.loadOlder}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex flex-none justify-end border-b border-border px-3 py-2">
                <Button onClick={() => setPreview(false)} size="sm" variant={!preview ? 'secondary' : 'ghost'}>{copy.raw}</Button>
                <Button onClick={() => setPreview(true)} size="sm" variant={preview ? 'secondary' : 'ghost'}>{copy.preview}</Button>
              </div>
              {source === undefined ? <p className="p-5 text-xs text-muted-foreground" role="status">{selectedVersionQuery.isError ? copy.failed : copy.loading}</p> : preview && document.format !== 'storyboard' ? (
                <div className="min-h-0 flex-1 overflow-y-auto p-6">
                  <Streamdown {...agentMarkdownSecurityProps} mode="static">{source}</Streamdown>
                </div>
              ) : <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-6 font-mono text-xs leading-6">{source}</pre>}
            </div>
          )}
          {proposalId && reviewable && diff ? (
            <footer className="flex flex-none flex-wrap items-center gap-2 border-t border-border px-4 py-3">
              <span className="mr-auto text-xs text-muted-foreground">{proposal?.status === 'conflict' ? copy.conflict : copy.applyPending}</span>
              <Button disabled={rejectMutation.isPending || applyMutation.isPending} onClick={() => rejectMutation.mutate()} size="sm" variant="ghost">{copy.discard}</Button>
              <Button disabled={applyMutation.isPending || rejectMutation.isPending} onClick={() => { if (confirmDraft()) applyMutation.mutate(undefined) }} size="sm">{copy.applyPending}</Button>
            </footer>
          ) : null}
          {conflict && !readOnly ? (
            <div className="absolute inset-x-6 bottom-20 z-20 grid max-h-[60%] gap-2 overflow-auto rounded-lg border border-warning bg-background p-4 shadow-floating">
              <p className="text-sm font-semibold">{copy.conflict}</p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setResolution(conflict.currentContent)} size="sm" variant="outline">{copy.keepCurrent}</Button>
                <Button onClick={() => setResolution(conflict.proposedContent)} size="sm" variant="outline">{copy.useAi}</Button>
                <Button onClick={() => setResolution(`${conflict.currentContent}\n${conflict.proposedContent}`)} size="sm" variant="outline">{copy.merge}</Button>
              </div>
              <Textarea className="min-h-48 font-mono text-xs" onChange={(event) => setResolution(event.target.value)} value={resolution} />
              <Button className="justify-self-end" disabled={applyMutation.isPending} onClick={() => { if (confirmDraft()) applyMutation.mutate(resolution) }} size="sm">{copy.apply}</Button>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
