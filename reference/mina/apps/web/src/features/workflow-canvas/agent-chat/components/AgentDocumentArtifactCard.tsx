import * as uiMessages from '@mina/i18n/messages'
import { CheckCircle2, FileText } from 'lucide-react'
import type { ChatDocumentPart } from '@mina/contracts/modules/chat'
import { Button } from '@mina/ui/components/button'
import { useQuery } from '@tanstack/react-query'

import { useI18n } from '../../../../app/i18n-provider'
import { useAgentChatUiStore } from '../store/agent-chat-ui-store'
import { getStoryDocumentProposal } from '../../../series-studio/api/story-documents.client'
import { studioKeys } from '../../../series-studio/api/studio-keys'

/**
 * A document a run produced, shown in the transcript as the artifact
 * it is rather than as a wall of text. The script belongs beside the
 * conversation, not inside a chat bubble — opening it is one click,
 * and the editing that follows happens in the preview.
 */
export function AgentDocumentArtifactCard({
  messageId,
  part,
  partIndex,
}: {
  messageId: string
  part: ChatDocumentPart
  partIndex: number
}) {
  const { locale, messages: m } = useI18n()
  const copy = {
    changes: (count: number) => uiMessages.ui_changes({ value1: count }, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    saved: (version: number) => uiMessages.ui_document_updated_automatically_v({ value1: version }, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    unchanged: uiMessages.ui_no_text_changes({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), viewChanges: uiMessages.ui_view_changes({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), viewDocument: uiMessages.ui_open_document({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    episodes: (count: number) => uiMessages.ui_episodes_identified({ value1: count }, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    history: uiMessages.ui_version_history({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), rollback: uiMessages.ui_changes_are_saved_restore_an_earlier_version_from_history({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    status: (value?: string) => value === 'applied' ? uiMessages.script_workbench_applied({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }) : value === 'rejected' ? uiMessages.ui_discarded({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }) : value === 'conflict' ? uiMessages.ui_overlapping_edits_need_merging({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }) : uiMessages.ui_pending_edit({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" })
}
  const openArtifact = useAgentChatUiStore((state) => state.openStageArtifact)
  const committed = part.landing?.kind === 'committed' ? part.landing : undefined
  const stats = part.landing?.stats
  const episodeCount = part.outline?.filter(entry => entry.level === 'episode').length
  const batchId = part.landing?.batchId ?? part.batch?.id
  const artifact = {
    ...(part.landing ? { documentId: part.landing.documentId } : {}),
    ...(batchId ? { batchId } : {}),
    messageId, partIndex,
  }
  const proposalLanding = part.landing?.kind === 'proposal' ? part.landing : undefined
  const proposalQuery = useQuery({
    enabled: Boolean(proposalLanding),
    queryFn: () => getStoryDocumentProposal(
      proposalLanding?.documentId ?? '',
      proposalLanding?.proposalId ?? '',
    ),
    queryKey: studioKeys.proposal(
      proposalLanding?.documentId ?? 'none',
      proposalLanding?.proposalId ?? 'none',
    ),
  })

  return (
    <section className="grid w-full gap-2 rounded-md border border-border-subtle bg-card p-3">
      <div className="flex min-w-0 items-center gap-2">
        <FileText aria-hidden="true" className="size-4 flex-none text-foreground-quaternary" />
        <span className="min-w-0 truncate text-caption font-medium text-foreground">
          {part.batch?.label ?? (part.protocol === 'storyboard'
            ? m.series_studio_artifact_storyboard()
            : m.series_studio_artifact_script())}
        </span>
        <span className="flex-none text-xs text-muted-foreground">
          {m.series_studio_artifact_size({ count: part.text.length.toLocaleString() })}
        </span>
      </div>
      <p className="line-clamp-2 text-xs leading-5 text-muted-foreground">
        {part.text.slice(0, 160)}
      </p>
      {committed ? (
        <div className="flex items-center gap-1.5 text-xs font-medium text-success">
          <CheckCircle2 aria-hidden className="size-3.5" />
          {committed.fromVersion === committed.toVersion
            ? `${copy.unchanged} · v${committed.toVersion}` : copy.saved(committed.toVersion)}
        </div>
      ) : null}
      {stats ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="rounded-sm bg-success/10 px-1.5 py-0.5 text-success">+{stats.addedLines}</span>
          <span className="rounded-sm bg-destructive/10 px-1.5 py-0.5 text-destructive">−{stats.deletedLines}</span>
          <span>{copy.changes(stats.hunkCount)}</span>
        </div>
      ) : null}
      {part.landing?.kind === 'proposal' ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>
            {copy.status(proposalQuery.data?.status)}
          </span>
        </div>
      ) : null}
      {committed ? <p className="text-xs text-muted-foreground">{copy.rollback}</p> : null}
      {episodeCount ? <p className="text-xs text-muted-foreground">{copy.episodes(episodeCount)}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => openArtifact?.({ ...artifact, view: 'document' })} size="sm" variant="outline">
          {copy.viewDocument}
        </Button>
        {proposalLanding || (committed && committed.toVersion > committed.fromVersion) ? (
          <Button onClick={() => openArtifact?.({
            ...artifact, view: 'changes',
            ...(proposalLanding ? { proposalId: proposalLanding.proposalId } : {}),
            ...(committed ? { fromVersion: committed.fromVersion, toVersion: committed.toVersion } : {}),
          })} size="sm" variant="outline">{copy.viewChanges}</Button>
        ) : null}
        {committed ? (
          <Button onClick={() => openArtifact?.({ ...artifact, view: 'history' })} size="sm" variant="ghost">{copy.history}</Button>
        ) : null}
      </div>
    </section>
  )
}
