import { useState } from 'react'
import { PanelLeftClose } from 'lucide-react'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'

import { useMessages } from '../../../../app/i18n-provider'
import { focusCanvasNode } from '../../../workflow-canvas/react-flow/canvas-viewport-focus'
import { storyboardIssueText } from '../../domain/storyboard-issue'
import type { ShotRow } from '../../domain/storyboard-join'
import { useEpisodeShotJoin } from '../../hooks/use-episode-shots'
import { useStoryDocument } from '../../hooks/use-story-document'
import { useStoryboardEdits } from '../../hooks/use-storyboard-edits'
import { ShotDetailDialog } from './ShotDetailDialog'
import { ShotTable } from './ShotTable'
import { ShotRewriteDialog } from './ShotRewriteDialog'

interface EpisodeShotRailProps {
  episodeId: string
  onClose(): void
  workflowId: string
  /** Asks the storyboard chain to write this shot in place; the stage owns the run. */
  onAiFillShot(shotId: string, index: number, instructions: string): Promise<unknown>
  /** Compiles the storyboard for these shots; the stage owns the run. */
  onPlanShots(shotIds: string[]): void
  planning: boolean
  error?: string | undefined
  scope: AssetScope
}

const railClassName = 'flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-border bg-background shadow-floating'
const headerClassName = 'flex h-10 flex-none items-center gap-2 border-b border-border px-2'
const MAX_LISTED_ISSUES = 3

/**
 * The shot list beside the shot-video canvas.
 *
 * The same rows as the storyboard stage, and the same operations on them: this
 * stage is where you notice that a shot should not exist, or that one is
 * missing, and having to walk back to the storyboard to act on it is how a
 * canvas ends up holding videos for shots nobody wants. Clicking a row goes to
 * the node that produces it.
 */
export function EpisodeShotRail({
  episodeId,
  onAiFillShot,
  onClose,
  onPlanShots,
  planning,
  error,
  scope,
  workflowId,
}: EpisodeShotRailProps) {
  const m = useMessages()
  const document = useStoryDocument(scope, 'storyboard', episodeId)
  const join = useEpisodeShotJoin(scope, episodeId)
  const edits = useStoryboardEdits({ document, episodeId, rows: join.rows, workflowId })
  const [pendingDelete, setPendingDelete] = useState<{ shotIds: string[]; withVideos: boolean }>()
  const [selectedShotIndex, setSelectedShotIndex] = useState<number>()
  // A shot with a node is shown on the canvas; one without has nothing to show
  // there, so it opens where it can be read and written instead.
  const [openShotId, setOpenShotId] = useState<string>()
  const [editingNewShotId, setEditingNewShotId] = useState<string>()
  const [rewriteShotId, setRewriteShotId] = useState<string>()
  const rewriteRow = join.rows.find(row => row.shotId === rewriteShotId)
  const openRow = join.rows.find((row) => row.shotId === openShotId)

  const openShot = (row: ShotRow) => {
    setSelectedShotIndex(row.index)
    if (row.boundNodeId) {
      focusCanvasNode(row.boundNodeId)
    }
    setEditingNewShotId(undefined)
    setOpenShotId(row.shotId)
  }

  return (
    <div className={railClassName}>
      <div className={headerClassName}>
        <span className="px-1 text-sm font-medium">{m.series_studio_shots_rail_title()}</span>
        <Button aria-label={m.series_studio_shots_rail_close()} className="ml-auto" onClick={onClose} size="icon-sm" variant="ghost">
          <PanelLeftClose aria-hidden="true" />
        </Button>
      </div>
      {join.parseErrors.length > 0 ? (
        <ul className="m-0 list-none space-y-0.5 border-b border-border bg-destructive/10 px-3 py-2 text-xs text-muted-foreground">
          {join.parseErrors.slice(0, MAX_LISTED_ISSUES).map((error, index) => (
            <li key={`${error.code}:${error.line}:${index}`}>{storyboardIssueText(error, m)}</li>
          ))}
        </ul>
      ) : null}
      {edits.editError || error ? (
        <p className="m-0 border-b border-border px-3 py-2 text-xs text-destructive" role="alert">{edits.editError ?? error}</p>
      ) : null}
      <ShotTable
        compact
        {...(edits.isSaving || planning ? {} : {
          onDelete: (shotIds: string[]) => setPendingDelete({ shotIds, withVideos: edits.boundVideoCount(shotIds) > 0 }),
          onEdit: (row: ShotRow) => { setOpenShotId(row.shotId); setEditingNewShotId(row.shotId) },
          ...(join.parseErrors.length === 0 ? {
            onAiFill: setRewriteShotId,
            onPlan: onPlanShots,
          } : {}),
          onUseCandidate: edits.adoptCandidateNode,
          onVideoSettings: (row: ShotRow) => {
            if (row.shotId && edits.createShotNode(row.shotId)) { setEditingNewShotId(undefined); setOpenShotId(row.shotId) }
          },
          onInsertAfter: async (shotId: string | undefined) => {
            const created = await edits.insertShot(shotId)
            if (created) {
              setEditingNewShotId(created)
              setOpenShotId(created)
            }
          },
        })}
        onSelect={openShot}
        rows={join.rows}
        selectedShotIndex={selectedShotIndex}
      />
      {rewriteRow?.shotId ? <ShotRewriteDialog syncVideo index={rewriteRow.index} onClose={() => setRewriteShotId(undefined)}
        onSubmit={instructions => onAiFillShot(rewriteRow.shotId!, rewriteRow.index, instructions)} /> : null}
      <ShotDetailDialog
        onClose={() => { setOpenShotId(undefined); setEditingNewShotId(undefined) }}
        onCreateNode={(shotId) => { edits.createShotNode(shotId) }}
        onUseCandidate={edits.adoptCandidateNode}
        onOpenShotOnCanvas={(nodeId) => { focusCanvasNode(nodeId); setOpenShotId(undefined) }}
        onSaveShot={async (shotId, draft) => {
          if (!await edits.updateShot(shotId, draft)) return false
          return Boolean(edits.createShotNode(shotId, draft))
        }}
        saveOpensVideo
        onSelectShot={(index) => setOpenShotId(join.rows.find((row) => row.index === index)?.shotId)}
        openForEditing={Boolean(editingNewShotId) && editingNewShotId === openShotId}
        row={openRow}
        continuity={join.continuity}
        rows={join.rows}
        saving={edits.isSaving}
        readOnly={planning}
        error={edits.editError}
        workflowId={workflowId}
      />
      <AlertDialog onOpenChange={(open) => !open && setPendingDelete(undefined)} open={Boolean(pendingDelete)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {m.series_studio_shot_delete_title({ count: pendingDelete?.shotIds.length ?? 0 })}
            </AlertDialogTitle>
            <AlertDialogDescription>{m.series_studio_shot_delete_body()}</AlertDialogDescription>
          </AlertDialogHeader>
          {edits.editError ? <p className="text-xs text-destructive" role="alert">{edits.editError}</p> : null}
          {pendingDelete && edits.boundVideoCount(pendingDelete.shotIds) > 0 ? (
            <p className="text-sm">
              {m.series_studio_shot_delete_with_videos({ count: edits.boundVideoCount(pendingDelete.shotIds) })}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{m.series_studio_cancel()}</AlertDialogCancel>
            <AlertDialogAction
              disabled={edits.isSaving}
              onClick={async (event) => {
                event.preventDefault()
                if (pendingDelete) {
                  if (await edits.removeShots(pendingDelete.shotIds)) setPendingDelete(undefined)
                }
              }}
              variant="destructive"
            >
              {m.series_studio_shot_delete_confirm()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
