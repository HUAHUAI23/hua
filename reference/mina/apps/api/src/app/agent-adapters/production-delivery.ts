import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import type { MediaComposition } from '@mina/contracts/modules/media/composition'
import type { MinaDbTransaction } from '../../db/client'
import { episodes, mediaCompositions, mediaObjects, projects, storyDocuments, tasks, workflows, workflowRunNodeTasks, workflowYjsSnapshots, workflowYjsUpdates } from '../../db/schema'
import { digest } from '../../lib/content-digest'
import { lockCompositionOwner } from '../../modules/media-compose/media-compositions.repository'
import { editIdentity } from '../../modules/production-editing/editing.service'
import type { ProductionWorkspace, WorkspaceOverview } from '../../modules/agent-capabilities/video-studio/ports'

export interface SelectedTake { shot: string; node: string; task: string; media: string; pinned: boolean }
interface Evidence {
  accountId: string
  workspace: ProductionWorkspace
  seen: WorkspaceOverview
  version: number | undefined
  final: MediaComposition | undefined
  selected: SelectedTake[]
}

/** No remote calls inside T4. All predicates refer to the observation made outside the lock. */
export const productionDeliveryGuard = ({ accountId, workspace, seen, version, final, selected }: Evidence, kind: string,
  candidate?: MediaComposition['timeline']) => {
  if (!['final', 'edit', 'script', 'storyboard'].includes(kind)) return undefined
  return async (tx: MinaDbTransaction) => {
    const { episodeId, projectId, workflowId } = workspace
    const [scope] = await tx.select({ id: episodes.id }).from(episodes).innerJoin(projects, eq(episodes.projectId, projects.id))
      .where(and(eq(episodes.id, episodeId), eq(episodes.accountId, accountId), eq(episodes.workflowId, workflowId),
        eq(projects.id, projectId), eq(projects.accountId, accountId), isNull(projects.deletedAt), isNull(episodes.deletedAt))).for('share')
    if (!scope) return false
    const document = async (type: 'episode_script' | 'storyboard' | 'edit') => {
      const [doc] = await tx.select({ id: storyDocuments.id, version: storyDocuments.version, content: storyDocuments.content })
        .from(storyDocuments).where(and(eq(storyDocuments.scopeType, 'project'), eq(storyDocuments.scopeId, projectId),
          eq(storyDocuments.accountId, accountId), eq(storyDocuments.episodeId, episodeId), eq(storyDocuments.docType, type), isNull(storyDocuments.deletedAt))).for('share')
      return doc
    }
    if (kind === 'script' || kind === 'storyboard') {
      const doc = await document(kind === 'script' ? 'episode_script' : 'storyboard')
      return !!doc && doc.id === seen[kind]?.id && doc.version === seen[kind]?.version
    }
    const media = new Set<string>()
    const timeline = candidate ?? final?.timeline
    if (candidate) for (const clip of candidate.clips) media.add(clip.mediaObjectId)
    if (kind === 'final' && !candidate) {
      const owner = `episode:${episodeId}`
      if (!final || !final.outputMediaObjectId || final.ownerRef !== owner) return false
      await lockCompositionOwner(tx, accountId, owner)
      const [cut] = await tx.select().from(mediaCompositions).where(and(eq(mediaCompositions.accountId, accountId), eq(mediaCompositions.ownerRef, owner)))
        .orderBy(desc(mediaCompositions.createdAt), desc(mediaCompositions.id)).limit(1).for('share')
      if (!cut || cut.id !== final.id || cut.status !== 'succeeded' || cut.workflowId !== workflowId ||
        cut.outputMediaObjectId !== final.outputMediaObjectId || digest(cut.timeline) !== digest(final.timeline)) return false
      media.add(final.outputMediaObjectId)
      for (const clip of final.timeline.clips) media.add(clip.mediaObjectId)
    }
    if (kind === 'edit' || timeline?.sourceEdit) {
      const doc = await document('edit')
      const source = kind === 'final' ? timeline?.sourceEdit : undefined
      if (!doc || !seen.edit || doc.version !== seen.edit.version || source && doc.id !== source.documentId) return false
      const edit = editIdentity(doc)
      if (seen.edit.hash !== edit.hash || source && (source.version !== doc.version || source.hash !== edit.hash ||
        digest(edit.media) !== digest(timeline?.clips.map(clip => clip.mediaObjectId)))) return false
      if (source && digest(edit.audio) !== digest(timeline?.audioRegions ?? [])) return false
      const audio = [...new Set(edit.audio.map(region => region.mediaObjectId))]
      if (audio.length) {
        const tracks = await tx.select({ id: mediaObjects.id }).from(mediaObjects).where(and(
          eq(mediaObjects.accountId, accountId), inArray(mediaObjects.kind, ['audio', 'video']), eq(mediaObjects.status, 'ready'),
          inArray(mediaObjects.id, audio), isNull(mediaObjects.deletedAt))).for('share')
        if (tracks.length !== audio.length) return false
      }
      for (const id of edit.media) media.add(id)
    } else {
      const storyboard = await document('storyboard')
      if (!timeline || !storyboard || storyboard.id !== seen.storyboard?.id || storyboard.version !== seen.storyboard.version) return false
      // FK writers for new node tasks and Yjs updates must wait until these comparisons finish.
      const [workflow] = await tx.select({ id: workflows.id }).from(workflows)
        .where(and(eq(workflows.id, workflowId), eq(workflows.accountId, accountId))).for('update')
      const [snapshot] = await tx.select({ version: workflowYjsSnapshots.version }).from(workflowYjsSnapshots)
        .where(eq(workflowYjsSnapshots.workflowId, workflowId)).for('share')
      const [pending] = await tx.select({ id: workflowYjsUpdates.id }).from(workflowYjsUpdates).where(eq(workflowYjsUpdates.workflowId, workflowId)).limit(1)
      if (!workflow || !snapshot || snapshot.version !== version || pending) return false
      const takes: SelectedTake[] = []
      for (const clip of timeline.clips) {
        const id = clip.shotId ?? /\[shot:([^\]]+)\]/.exec(clip.label ?? '')?.[1]
        const matches = selected.filter(take => (!id || take.shot === id) && take.media === clip.mediaObjectId)
        if (matches.length !== 1) return false
        takes.push(matches[0]!)
      }
      const latest = new Map((await tx.selectDistinctOn([workflowRunNodeTasks.nodeId], {
        node: workflowRunNodeTasks.nodeId, task: workflowRunNodeTasks.taskId,
      }).from(workflowRunNodeTasks).where(and(eq(workflowRunNodeTasks.workflowId, workflowId),
        inArray(workflowRunNodeTasks.nodeId, takes.map(take => take.node))))
        .orderBy(asc(workflowRunNodeTasks.nodeId), desc(workflowRunNodeTasks.createdAt), desc(workflowRunNodeTasks.id))).map(row => [row.node, row.task]))
      const outputs = await tx.select({ id: tasks.id, output: tasks.output }).from(tasks)
        .where(and(eq(tasks.accountId, accountId), eq(tasks.status, 'succeeded'), inArray(tasks.id, takes.map(take => take.task)))).for('share')
      for (const take of takes) {
        if (!take.pinned && latest.get(take.node) !== take.task) return false
        if (!outputs.find(row => row.id === take.task)?.output?.resources?.some(r => r.kind === 'video' && r.mediaObjectId === take.media)) return false
      }
    }
    if (!media.size) return false
    const ready = await tx.select({ id: mediaObjects.id }).from(mediaObjects).where(and(
      eq(mediaObjects.accountId, accountId), eq(mediaObjects.kind, 'video'), eq(mediaObjects.status, 'ready'),
      inArray(mediaObjects.id, [...media]), isNull(mediaObjects.deletedAt))).for('share')
    return media.size === ready.length
  }
}
