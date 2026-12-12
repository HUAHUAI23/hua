/** Hosts the episode script stage, its document preview, and isolated local revisions. */
import { useEffect, useMemo, useState } from 'react'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import { Button } from '@mina/ui/components/button'

import { useI18n, useMessages } from '../../../../app/i18n-provider'
import type { AgentChatThreadController } from '../../../workflow-canvas/agent-chat/api/use-agent-chat-thread'
import { AgentMessageCard } from '../../../workflow-canvas/agent-chat/components/AgentMessageCard'
import { useAgentChatUiStore } from '../../../workflow-canvas/agent-chat/store/agent-chat-ui-store'
import { StageActionError } from '../StageActionError'
import { shouldShowStageOutputs } from '../../domain/stage-output-visibility'
import { createEpisodeAssetExtractionAction } from '../../domain/episode-asset-action'
import { useDocumentRevisions } from '../../hooks/use-document-revisions'
import type { useStageAction } from '../../hooks/use-stage-action'
import { useStageBinding } from '../../hooks/use-stage-binding'
import { useStageRunActivity } from '../../hooks/use-stage-run-activity'
import { useStoryDocument } from '../../hooks/use-story-document'
import { useScriptPreviewStore } from '../../store/script-preview'
import { useDocumentReviewStore } from '../../store/document-review'
import { ScriptPreviewPanel } from '../script/ScriptPreviewPanel'
import { StageOutputsCard } from '../script/StageOutputsCard'
import { StageSplit } from '../StageSplit'
import { stageSurface } from '../../../workflow-canvas/agent-chat/domain/chat-surface'

interface EpisodeScriptTabProps {
  controller: AgentChatThreadController
  episodeId: string
  onExtractAssets(): void
  scope: AssetScope
  stageAction: ReturnType<typeof useStageAction>
  threadId: string | undefined
}

const tabClassName = 'flex min-h-0 flex-1 flex-col'
const actionBarClassName = 'flex flex-none items-center justify-end gap-2 border-t border-border px-4 py-3'
const CURRENT_OUTPUT_ID = 'current'

/**
 * The episode's own editable script, worked the same way as an unlocked batch:
 * the conversation is the surface, the document is what it produced,
 * and the outputs index keeps every saved version one click away. A
 * chain run and a hand edit both write a new version, so refining in
 * conversation and typing in the panel are the same operation.
 */
export function EpisodeScriptTab({
  controller,
  episodeId,
  onExtractAssets,
  scope,
  stageAction,
  threadId,
}: EpisodeScriptTabProps) {
  const m = useMessages()
  const { locale } = useI18n()
  const document = useStoryDocument(scope, 'episode_script', episodeId)
  const revisionsQuery = useDocumentRevisions(document.document?.id, document.document?.version)
  const runWorking = useStageRunActivity(threadId, 'writing.screenplay')
  const previewOpen = useScriptPreviewStore((state) => state.open)
  const previewExpanded = useScriptPreviewStore((state) => state.expanded)
  const openPreview = useScriptPreviewStore((state) => state.setOpen)
  const [selectedOutputId, setSelectedOutputId] = useState(CURRENT_OUTPUT_ID)

  useStageBinding('writing.screenplay', {
    docType: 'episode_script',
    episodeId,
  })

  // Older versions are read-only history; only the current one is the
  // document the conversation and the editor both write.
  const revisions = useMemo(
    () => (revisionsQuery.data ?? []).filter((revision) => revision.version !== document.document?.version),
    [document.document?.version, revisionsQuery.data],
  )
  const selectedRevision = revisions.find((revision) => revision.id === selectedOutputId)
  const scriptOpen = Boolean(document.document) && previewOpen
  const scriptExpanded = scriptOpen && previewExpanded
  const outputsCardVisible = shouldShowStageOutputs({
    documentPanelOpen: scriptOpen,
    hasOutputs: Boolean(document.document),
  })

  useEffect(() => setSelectedOutputId(CURRENT_OUTPUT_ID), [document.document?.id])

  // The transcript's document cards open the script beside the
  // conversation, exactly as the script-batch stage does.
  useEffect(() => {
    useAgentChatUiStore.getState().setOpenStageArtifact((artifact) => {
      setSelectedOutputId(CURRENT_OUTPUT_ID)
      openPreview(true)
      if (artifact.documentId && artifact.view !== 'document') {
        useDocumentReviewStore.getState().open({
          documentId: artifact.documentId,
          ...(artifact.view ? { view: artifact.view } : {}),
          ...(artifact.fromVersion !== undefined ? { fromVersion: artifact.fromVersion } : {}),
          ...(artifact.toVersion !== undefined ? { toVersion: artifact.toVersion } : {}),
          ...(artifact.hunkId ? { hunkId: artifact.hunkId } : {}),
          ...(artifact.proposalId ? { proposalId: artifact.proposalId } : {}),
        })
      }
    })
    return () => useAgentChatUiStore.getState().setOpenStageArtifact(undefined)
  }, [openPreview])

  return (
    <div className={tabClassName}>
      <StageSplit
        {...(scriptOpen
          ? {
              aside: (
                <ScriptPreviewPanel
                  document={document.document}
                  generatingLabel={m.series_studio_script_generating()}
                  heading={m.series_studio_episode_tab_script()}
                  isGenerating={runWorking}
                  isSaving={document.save.isPending}
                  isSelectionSubmitting={stageAction.isRunning}
                  onReload={document.refresh}
                  onSave={async (content, expectedVersion) => (await document.save.mutateAsync({ content, expectedVersion })).item}
                  onSubmitSelectionInstruction={async (instruction, selectedRange, selectionThreadId) => {
                    if (!document.document) {
                      return
                    }
                    await stageAction.runAsync({
                      chainKey: 'writing.screenplay',
                      documentTarget: {
                        docType: 'episode_script',
                        episodeId,
                        selection: {
                          ...selectedRange,
                          version: selectedRange.version,
                        },
                      },
                      text: instruction,
                      threadId: selectionThreadId,
                    })
                  }}
                  projectId={scope.id}
                  {...(selectedRevision
                    ? {
                        revisionPreview: {
                          content: selectedRevision.content,
                          id: selectedRevision.id,
                          label: m.series_studio_script_version({ version: selectedRevision.version }),
                          outline: [],
                          version: selectedRevision.version,
                        },
                      }
                    : {})}
                  saveConflict={document.save.isError}
                />
              ),
            }
          : {})}
        asideDefaultSize={scriptExpanded ? '96%' : '46%'}
        asideMaxSize="96%"
        asideMinSize="30%"
        id="mina.series-studio.episode-script"
      >
        <div className="relative flex h-full min-h-0 flex-1 py-3 pl-3">
          {scriptExpanded ? null : (
            <div className="mx-auto flex min-h-0 w-full max-w-[52rem] flex-1 flex-col">
              <AgentMessageCard
                closable={false}
                controller={controller}
                emptyState={(
                  <div className="flex max-w-md flex-col items-center gap-3 text-center">
                    <h2 className="text-sm font-semibold">{m.series_studio_episode_script_empty_title()}</h2>
                    <p className="text-xs leading-5 text-muted-foreground">
                      {m.series_studio_episode_script_empty_body()}
                    </p>
                  </div>
                )}
                onClose={() => undefined}
                planEpisodeId={episodeId}
                // This stage rewrites this episode's script and nothing
                // else; the asset and shot turns belong to their stages.
                surface={stageSurface('writing.screenplay')}
                title={m.series_studio_episode_tab_script()}
              />
            </div>
          )}
          {outputsCardVisible && document.document ? (
            <StageOutputsCard
              activeId={selectedOutputId}
              onOpen={(id) => {
                setSelectedOutputId(id)
                openPreview(true)
              }}
              outputs={[
                {
                  id: CURRENT_OUTPUT_ID,
                  meta: m.series_studio_script_version({ version: document.document.version }),
                  title: m.series_studio_episode_tab_script(),
                },
                ...revisions.map((revision) => ({
                  id: revision.id,
                  meta: m.series_studio_artifact_size({ count: revision.content.length.toLocaleString() }),
                  title: m.series_studio_script_version({ version: revision.version }),
                })),
              ]}
            />
          ) : null}
        </div>
      </StageSplit>
      <div className={actionBarClassName}>
        {stageAction.error ? (
          <StageActionError className="mr-auto" error={stageAction.error} />
        ) : null}
        <Button
          disabled={!document.document || stageAction.isRunning || runWorking}
          onClick={async () => {
            if (!document.document) return
            try {
              await stageAction.runAsync(createEpisodeAssetExtractionAction(episodeId, locale))
              onExtractAssets()
            } catch {
              // The stage action owns the error state shown above.
            }
          }}
        >
          {m.series_studio_assets_extract_action()}
        </Button>
      </div>
    </div>
  )
}
