import { archiveMaterials, materialCount, materialPage } from './editroom-index'
import { createHash } from 'node:crypto'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import {
  agentSessions,
  canvasMediaReferences,
  mediaObjects,
  chatMessageParts,
  chatMessages,
  attachmentTexts,
} from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../../modules/accounts/auth-middleware'
import type { AccountsService } from '../../modules/accounts/accounts.service'
import {
  readyForFirstHandoff,
  type HandoffShot,
  AudioMeasurementSchema,
  PickupDetailsSchema,
  type PickupRecord,
  type RoomCommand,
  RoomMaterialsSchema,
  RoomRequestSchema,
  RoomResponseSchema,
  RoomSourceSchema,
} from '@mina/contracts/modules/production/edit-protocol'
import { type ProductionPorts, type RoomPort } from '../../modules/agent-capabilities'
import type { KernelDeps } from '../../modules/agent-kernel/services/kernel-deps'

const unavailable = () => new HttpError(404, 'EDITROOM_UNAVAILABLE', 'Editing room unavailable.')
const conflict = () =>
  new HttpError(409, 'EDITROOM_CHANGED', 'The editing requirements changed. Read the latest version before saving.')
const workspace = z.object({ projectId: z.string(), workflowId: z.string(), episodeId: z.string() })
const id = () => crypto.randomUUID()
interface Snapshot {
  sourceId: string
  name: string
  text?: string
  characters: number
  messageSeq?: number
  attachmentId?: string
  mediaObjectId?: string
  hash: string
}
function snapshot(sourceId: string, name: string, text: string, mediaObjectId?: string): Snapshot {
  return {
    sourceId,
    name,
    text,
    characters: text.length,
    hash: createHash('sha256').update(text).digest('hex'),
    ...(mediaObjectId ? { mediaObjectId } : {}),
  }
}

// The session journal is append-only. Confirmations freeze exactly what production received.
function pickupState(events: unknown[]) {
  const records = new Map<string, PickupRecord>()
  for (const raw of events) {
    const e = raw as RoomCommand & { id: string; requirementsVersion: number }
    if (e.action === 'pickup') {
      records.set(e.id, {
        ...PickupDetailsSchema.parse(e),
        id: e.id,
        prior: e.prior,
        revision: 1,
        state: 'pending',
        requirementsVersion: e.requirementsVersion,
        batches: [],
        plans: [],
      })
    } else if (e.action === 'confirm') {
      for (const item of e.items) {
        const p = records.get(item.requestId)!
        p.state = 'confirmed'
        p.note = item.note
        p.revision++
      }
    } else if ('requestId' in e) {
      const p = records.get(e.requestId)
      if (!p) continue
      p.revision++
      switch (e.action) {
        case 'revise':
          records.set(p.id, {
            ...PickupDetailsSchema.parse(e),
            id: p.id,
            prior: p.prior,
            revision: p.revision,
            state: 'pending',
            requirementsVersion: e.requirementsVersion,
            batches: [],
            plans: [],
          })
          break
        case 'decline':
          p.state = 'declined'
          p.note = e.note
          break
        case 'cancel':
          p.state = 'cancelled'
          break
        case 'return':
          p.state = 'returned'
          break
        case 'question':
          p.question = e.text
          delete p.reply
          break
        case 'reply':
          p.reply = e.text
          break
        default:
          p.revision--
      }
    }
  }
  return records
}

export function createRoomPort(
  db: MinaDbClient,
  deps: Pick<KernelDeps, 'repository'> & {
    overview: (...args: Parameters<ProductionPorts['reader']['overview']>) => Promise<{ shots: readonly HandoffShot[] }>
    publish?: (accountId: string, sessionId: string, kind: string) => void
    measureAudio?: (accountId: string, mediaObjectId: string) => Promise<unknown>
    runner: Pick<KernelDeps['runner'], 'createConversation'>
  },
) {
  const repo = deps.repository
  async function notice(tx: MinaDbTransaction, target: string, key: string, text: string) {
    const session = await repo.findSessionById(target, tx)
    if (!session) throw unavailable()
    const written = await repo.appendItems(session, [{ kind: 'notice', refId: key, payload: { text } }], tx)
    if (!written.length || session.paused) return
    let objective = await repo.findOpenObjective(session.id, tx)
    if (!objective && session.workMode === 'task' && session.workGoal && session.workStatus === 'completed') {
      objective = await repo.ensureObjective({ sessionId: target, accountId: session.accountId, goal: session.workGoal }, tx)
      await repo.updateSession(target, { workStatus: 'working', workStopReason: null }, tx)
    }
    await repo.enqueueOutbox(
      {
        id: id(),
        sessionId: target,
        kind: 'session.wake',
        eventKey: key,
        ...(objective ? { objectiveId: objective.id } : {}),
        payload: { key, cards: [], controlRevision: objective?.controlRevision },
      },
      tx,
    )
  }
  const run: RoomPort = async (context, command, by) => {
    if (command.action !== 'audio') {
      const result = await transact(context, command, by)
      // Publish only after commit. A signal contains no request or document contents.
      if (!['read', 'source', 'materials'].includes(command.action))
        deps.publish?.(context.accountId, context.sessionId, command.action)
      return result
    }
    if (!deps.measureAudio) throw unavailable()
    const [allowed] = await db.execute(sql`
      SELECT 1 FROM agent_sessions s JOIN editroom_materials b ON b.session_id=s.id
      JOIN media_objects m ON m.id=b.media AND m.account_id=s.account_id
      WHERE s.id=${context.sessionId} AND s.account_id=${context.accountId} AND s.deleted_at IS NULL
        AND s.settings->>'editing'='advanced' AND s.agent_key='editroom' AND b.media=${command.mediaObjectId}
        AND m.kind IN ('audio','video') AND m.status='ready' AND m.deleted_at IS NULL LIMIT 1`)
    if (!allowed) throw unavailable()
    return deps.measureAudio(context.accountId, command.mediaObjectId)
  }
  const transact: RoomPort = async ({ accountId, sessionId, idempotencyKey }, command, by) =>
    db.transaction(async (tx) => {
      if (command.action === 'audio') throw unavailable()
      const reading = ['read', 'source', 'materials'].includes(command.action)
      if (reading) await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`)
      const [caller] = await tx
        .select()
        .from(agentSessions)
        .where(and(eq(agentSessions.id, sessionId), eq(agentSessions.accountId, accountId), isNull(agentSessions.deletedAt)))
      if (!caller || caller.settings.editing !== 'advanced') throw unavailable()
      const editing = caller.agentKey === 'editroom'
      const parentId = editing ? caller.parentSessionId : sessionId
      if (!parentId || (!editing && caller.agentKey !== 'aigc')) throw unavailable()
      if (!reading) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${accountId}),hashtext(${'room:' + parentId}))`)
      const ref = workspace.parse(caller.workspaces.production?.ref)
      const linked = editing ? [] : await tx
        .select({ id: agentSessions.id, workspaces: agentSessions.workspaces })
        .from(agentSessions)
        .where(
          and(
            eq(agentSessions.accountId, accountId),
            eq(agentSessions.parentSessionId, parentId),
            eq(agentSessions.agentKey, 'editroom'),
            isNull(agentSessions.deletedAt),
          ),
        )
      let editorId = editing
        ? caller.id
        : linked.find((row) => {
            const existing = workspace.parse(row.workspaces.production?.ref)
            return (
              existing.episodeId === ref.episodeId &&
              existing.workflowId === ref.workflowId &&
              existing.projectId === ref.projectId
            )
          })?.id
      const creating = !editorId
      if (!editorId) {
        if (command.action !== 'handoff') throw unavailable()
        // Check under the room lock before allocating a thread. Pickups never lock an existing room.
        const { shots } = await deps.overview(
          { sessionId, accountId, userId: caller.userId, settings: caller.settings, locale: caller.locale ?? 'en' },
          ref,
        )
        if (!readyForFirstHandoff(shots))
          throw new HttpError(409, 'EDITROOM_FOOTAGE_PENDING', 'Finish every storyboard video before the first handoff.')
        const { threadId } = await deps.runner.createConversation({
          accountId,
          userId: caller.userId,
          ...(caller.model ? { model: caller.model } : {}),
        })
        editorId = 'agent_session_' + id().replaceAll('-', '').slice(0, 20)
        const goal = caller.workGoal || 'Edit the supplied footage according to the shared requirements.'
        await tx.insert(agentSessions).values({
          id: editorId,
          accountId,
          threadId,
          userId: caller.userId,
          agentKey: 'editroom',
          parentSessionId: parentId,
          workMode: 'task',
          workStatus: 'working',
          autonomy: 'checkpoint',
          settings: { ...caller.settings, editingOwner: 'editor' },
          locale: caller.locale,
          model: caller.model,
          workspaces: { production: { ref } },
          brief: caller.brief,
        })
        await repo.ensureObjective({ sessionId: editorId, accountId, goal }, tx)
      }
      const scope = { ...ref, editorId, accountId }
      if (command.action === 'materials') return materialPage(tx, scope, command.before)
      // Read only handoff metadata. Old inline snapshots remain readable by sourceId.
      const sourceQuery = sql`FROM agent_session_items i CROSS JOIN LATERAL jsonb_array_elements(i.payload->'sources') s
        WHERE i.session_id=${editorId} AND i.account_id=${accountId} AND i.kind='notice'
          AND (i.ref_id='room:brief:1' OR i.ref_id LIKE 'room:context:%')`
      if (command.action === 'source') {
        const [row] = await tx.execute<{ source: Snapshot }>(sql`SELECT s AS source ${sourceQuery}
          AND s->>'sourceId'=${command.sourceId} ORDER BY i.seq LIMIT 1`)
        const source = row?.source
        if (!source) throw unavailable()
        let text = source.text
        if (source.messageSeq) {
          const [message] = await tx.execute(sql`SELECT payload->>'text' AS text FROM agent_session_items
            WHERE session_id=${parentId} AND account_id=${accountId} AND kind='user' AND seq=${source.messageSeq}`)
          text = message?.text as string | undefined
        } else if (source.attachmentId && source.mediaObjectId) {
          const [doc] = await tx.select({ text: attachmentTexts.text }).from(attachmentTexts).where(and(
            eq(attachmentTexts.accountId, accountId), eq(attachmentTexts.id, source.attachmentId),
            eq(attachmentTexts.mediaObjectId, source.mediaObjectId)))
          text = doc?.text
        }
        if (typeof text !== 'string' || createHash('sha256').update(text).digest('hex') !== source.hash) throw unavailable()
        const end = command.offset + command.limit
        return RoomSourceSchema.parse({ ...source, offset: command.offset, total: text.length,
          text: text.slice(command.offset, end), ...(end < text.length ? { nextOffset: end } : {}) })
      }
      if (command.action === 'handoff' && editing) throw unavailable()
      if (command.action === 'handoff' && !editing) {
        const goal = caller.workGoal || 'Edit the supplied footage according to the shared requirements.'
        const known = new Set((await tx.execute(sql`SELECT s->>'sourceId' AS id ${sourceQuery}`)).map(row => String(row.id)))
        const messages = await tx.execute<{ seq: number; refId: string | null; payload: Record<string, unknown> }>(sql`
          SELECT seq, ref_id AS "refId", payload FROM agent_session_items WHERE session_id=${parentId}
            AND account_id=${accountId} AND kind='user' AND payload->>'objectiveId' IS NOT DISTINCT FROM ${caller.activeObjectiveId ?? null}::text
            ${known.size ? sql`AND seq::text NOT IN ${[...known]}` : sql``} ORDER BY seq`)
        const words = messages.map((item) => item.payload.text)
        const sources: Snapshot[] = []
        const objective = caller.activeObjectiveId ? await repo.findObjective(caller.activeObjectiveId, tx) : undefined
        const goalId =
          'goal:' +
          (objective?.id ?? 'conversation') +
          ':' +
          (objective?.revision ?? 0) +
          ':' +
          createHash('sha256').update(goal).digest('hex').slice(0, 12)
        if (!known.has(goalId)) sources.push(snapshot(goalId, 'goal', goal))
        for (const item of messages) {
          if (known.has(String(item.seq))) continue
          if (item.payload.text) {
            const message = snapshot(String(item.seq), 'message', String(item.payload.text))
            if (message.characters > 8000) {
              message.messageSeq = item.seq
              delete message.text
            }
            sources.push(message)
          }
          if (!item.refId || !Array.isArray(item.payload.attachments)) continue
          const parts = await tx
            .select({ part: chatMessageParts.content, index: chatMessageParts.orderIndex })
            .from(chatMessageParts)
            .innerJoin(chatMessages, eq(chatMessageParts.messageId, chatMessages.id))
            .where(
              and(eq(chatMessages.threadId, caller.threadId), eq(chatMessages.id, item.refId), eq(chatMessages.role, 'user')),
            )
          for (const { part, index } of parts) {
            if ((part.type !== 'file' && part.type !== 'image') || known.has(item.refId + ':' + index)) continue
            let body = part.type === 'file' ? (part.extracted?.text ?? '') : ''
            if (part.type === 'file' && part.extractedRef) {
              const [doc] = await tx
                .select()
                .from(attachmentTexts)
                .where(
                  and(
                    eq(attachmentTexts.id, part.extractedRef.id),
                    eq(attachmentTexts.accountId, accountId),
                    eq(attachmentTexts.mediaObjectId, part.mediaObjectId),
                    eq(attachmentTexts.contentHash, part.extractedRef.contentHash),
                  ),
                )
              if (!doc) throw unavailable()
              body = doc.text
            }
            const source = snapshot(item.refId + ':' + index, part.type === 'file' ? part.name : part.alt || 'image',
              body, part.mediaObjectId)
            if (part.type === 'file' && part.extractedRef) {
              source.attachmentId = part.extractedRef.id
              delete source.text
            }
            sources.push(source)
          }
        }
        const attached = sources.flatMap((s) => (s.mediaObjectId ? [s.mediaObjectId] : []))
        if (attached.length)
          await tx
            .insert(canvasMediaReferences)
            .values(
              [...new Set(attached)].map((mediaObjectId) => ({
                workflowId: ref.workflowId,
                nodeId: 'edit:' + ref.episodeId,
                mediaObjectId,
              })),
            )
            .onConflictDoNothing()
        await archiveMaterials(tx, scope, { history: true, uploads: sources })
        const text = [
          command.brief,
          command.advice,
          goal,
          ...words.filter((word) => typeof word === 'string' && word.length <= 8000),
          JSON.stringify(caller.brief),
        ]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 60000)
        if (!creating && sources.length) {
          const refId =
            'room:context:' +
            createHash('sha256')
              .update(JSON.stringify(sources.map((s) => s.sourceId)))
              .digest('hex')
          const result = 'Production context updated. Compare with the editing requirements. ' + goal
          await repo.appendItems(
            { id: editorId, accountId },
            [{ kind: 'notice', refId, payload: { text: result, sources, event: { action: 'context', result } } }],
            tx,
          )
          await notice(tx, editorId, refId + ':notify', result)
        }
        if (creating) {
          await repo.appendItems(
            { id: editorId, accountId },
            [
              {
                kind: 'notice',
                refId: 'room:brief:1',
                payload: {
                  text: 'Production handoff. Read the shared requirements with read_room.',
                  sources,
                  room: { version: 1, by: 'production', text },
                },
              },
            ],
            tx,
          )
          await notice(
            tx,
            editorId,
            'room:start:' + editorId,
            'Production supplied the workspace and historical takes. No spending approved.',
          )
        }
      }
      const key = 'room:event:' + idempotencyKey
      const overview = command.action === 'read' && command.overview && by === 'person' && !editing
      const sources = (await tx.execute<{ source: Snapshot }>(sql`
        SELECT CASE WHEN ${!!overview} AND s->>'name'<>'goal' THEN '{}'::jsonb
          WHEN s->>'name'='goal' OR NOT (s ? 'characters') THEN s ELSE s-'text' END AS source
        ${sourceQuery} ORDER BY i.seq`)).map(({ source }) => source)
      const requested = command.action === 'read' ? command.version : undefined
      const docs = await tx.execute<{ version: number; by: string; text: string }>(sql`
        WITH revisions AS (
          SELECT seq, (payload->'room'->>'version')::int AS version FROM agent_session_items
          WHERE session_id=${editorId} AND kind='notice' AND ref_id LIKE 'room:%' AND payload ? 'room'
        )
        SELECT r.version, i.payload->'room'->>'by' AS by,
          CASE WHEN r.version=coalesce(${requested ?? null}::int,max(r.version) OVER ()) THEN i.payload->'room'->>'text' END AS text
        FROM revisions r JOIN agent_session_items i ON i.session_id=${editorId} AND i.seq=r.seq ORDER BY r.seq`)
      const documents = Array.from(docs)
      const latest = documents.at(-1)
      if (!latest) throw unavailable()
      const [saved] = reading ? [] : await tx.execute(sql`SELECT payload->>'fingerprint' AS fingerprint
        FROM agent_session_items WHERE session_id=${editorId} AND kind='notice' AND ref_id=${key}`)
      const eventScope = sql`FROM agent_session_items WHERE session_id=${editorId} AND kind='notice'
        AND ref_id LIKE 'room:%' AND payload ? 'event'`
      const pickupRows = await tx.execute(sql`SELECT payload->'event' AS event ${eventScope}
        AND payload->'event'->>'action' IN ('pickup','revise','confirm','decline','cancel','return','question','reply') ORDER BY seq`)
      const events: unknown[] = pickupRows.map(row => row.event)
      const fingerprint = createHash('sha256')
        .update(JSON.stringify([sessionId, by, command]))
        .digest('hex')
      if (saved && saved.fingerprint !== fingerprint && !['read', 'source', 'handoff'].includes(command.action))
        throw conflict()
      if (!saved && command.action === 'handoff') {
        const event = { action: 'handoff', by, id: key, result: command.advice ?? command.brief }
        await repo.appendItems(
          { id: editorId, accountId },
          [{ kind: 'notice', refId: key, payload: { text: 'Handoff received.', event, fingerprint } }],
          tx,
        )
        events.push(event)
        if (!creating && event.result) await notice(tx, editorId, key + ':update', event.result)
      }
      if (!saved && command.action !== 'read' && command.action !== 'handoff') {
        if (editing === (command.action === 'return' || command.action === 'question')) throw unavailable()
        if (['confirm', 'decline', 'reply'].includes(command.action) && by !== 'person') throw unavailable()
        if (command.action === 'write' && latest.version !== command.baseVersion) throw conflict()
        if (command.action === 'add') {
          const [media] = await tx
            .select()
            .from(mediaObjects)
            .where(
              and(
                eq(mediaObjects.id, command.mediaObjectId),
                eq(mediaObjects.accountId, accountId),
                eq(mediaObjects.status, 'ready'),
                isNull(mediaObjects.deletedAt),
              ),
            )
            .for('share')
          if (!media || !['audio', 'video', 'image'].includes(media.kind)) throw unavailable()
          await tx
            .insert(canvasMediaReferences)
            .values({ workflowId: ref.workflowId, nodeId: 'edit:' + ref.episodeId, mediaObjectId: media.id })
            .onConflictDoNothing()
          await archiveMaterials(tx, scope, { uploads: [command] })
        }
        const records = pickupState(events)
        const lookup = (id: string) => {
          const p = records.get(id)
          if (!p) throw unavailable()
          return p
        }
        const approved: PickupRecord[] = []
        if (command.action === 'confirm') {
          const seen = new Set<string>()
          for (const d of command.items) {
            const p = lookup(d.requestId)
            if (seen.has(p.id) || p.state !== 'pending' || p.revision !== d.revision || p.requirementsVersion !== latest.version)
              throw conflict()
            seen.add(p.id)
            approved.push({ ...p, state: 'confirmed', note: d.note, revision: p.revision + 1 })
          }
        }
        if ('requestId' in command) {
          const p = lookup(command.requestId)
          if ('revision' in command && command.revision !== p.revision) throw conflict()
          if (command.action === 'revise' || command.action === 'decline') {
            if (p.state !== 'pending') throw conflict()
          } else if (p.state !== 'confirmed') throw conflict()
          if (command.action === 'reply' && (!p.question || p.reply)) throw conflict()
        }
        if (command.action === 'pickup' && command.prior && ['pending', 'confirmed'].includes(lookup(command.prior).state))
          throw conflict()
        const revision = command.action === 'write' ? { version: latest.version + 1, by, text: command.text } : undefined
        const event = { ...command, by, id: key, requirementsVersion: latest.version, ...(approved.length ? { approved } : {}) }
        const text = revision ? `Editing requirements v${revision.version} by ${by}. See read_room.` : JSON.stringify(event)
        await repo.appendItems(
          { id: editorId, accountId },
          [{ kind: 'notice', refId: key, payload: { text, fingerprint, ...(revision ? { room: revision } : { event }) } }],
          tx,
        )
        if (revision) documents.push(revision)
        else events.push(event)
        if (by === 'person' && ['write', 'add', 'decline', 'revise', 'pickup'].includes(command.action))
          await notice(tx, editorId, key + ':notify', text)
        if (command.action === 'cancel')
          await notice(tx, parentId, key + ':cancel', 'Pickup withdrawn. Keep existing footage. ' + text)
        if (approved.length)
          await notice(
            tx,
            parentId,
            key + ':pickup',
            'Human confirmed. No spend authorized. Use each id as pickupId. Read requirements by version, ask_pickup_question for clarification, report via return_pickup. ' +
              JSON.stringify(approved),
          )
        if (command.action === 'reply') await notice(tx, parentId, key + ':reply', text)
        if (command.action === 'return')
          await notice(tx, editorId, key + ':return', 'Production response. Recheck list_takes and read_room. ' + text)
      }
      if (command.action === 'return') await archiveMaterials(tx, scope, { history: true })
      const historyOnly = command.action === 'read' && command.eventBefore !== undefined && by === 'person'
      const page = historyOnly ? { media: [] } : overview ? { media: [], mediaCount: await materialCount(tx, editorId) }
        : await materialPage(tx, scope, command.action === 'read' ? command.mediaBefore : undefined,
        command.action === 'add' ? command.mediaObjectId : undefined)
      const document = requested ? documents.find(d => d.version === requested) : documents.at(-1)
      if (!document) throw unavailable()
      const parent = editing ? await repo.findSessionById(parentId, tx) : caller
      const currentGoal = parent?.accountId === accountId ? parent.workGoal : undefined
      const handedGoal = sources.filter((s) => s.name === 'goal').at(-1)?.text
      const status = await repo.findSessionById(editorId, tx)
      const records = pickupState(events)
      const jobs = await tx.execute(
        sql`select id,status,total_targets as total,settled_targets as done,failed_targets as failed,args->>'pickupId' as pickup,tool,session_id from agent_session_jobs where account_id=${accountId} and session_id in (${parentId},${editorId})
          and (status='running' or args ? 'pickupId') order by started_at`,
      )
      for (const j of jobs)
        if (j.session_id === parentId)
          records.get(String(j.pickup))?.batches.push({
            id: String(j.id),
            status: String(j.status),
            total: Number(j.total),
            done: Number(j.done),
            failed: Number(j.failed),
          })
      if (records.size) {
        const plans = await tx.execute(
          sql`select p.id,p.status,p.body->'args'->>'pickupId' as pickup,g.id as gate from agent_execution_plans p left join agent_session_gates g on g.session_id=p.session_id and g.plan_id=p.id and g.status='open' where p.session_id=${parentId} and p.account_id=${accountId} and p.body->'args' ? 'pickupId' order by p.created_at`,
        )
        for (const p of plans)
          records
            .get(String(p.pickup))
            ?.plans.push({ id: String(p.id), status: String(p.status), gate: p.gate ? String(p.gate) : null })
      }
      const attachments: { handle: string; name: string; mediaObjectId: string }[] = []
      // Include earlier chat uploads, even when a room is reopened after a blocked turn.
      if (editing && command.action === 'read' && !historyOnly) {
        const available = await tx.select({ message: chatMessages.id, index: chatMessageParts.orderIndex, mediaObjectId: mediaObjects.id,
          name: sql<string>`coalesce(${chatMessageParts.content}->>'name',${chatMessageParts.content}->>'alt','image')` })
          .from(chatMessageParts).innerJoin(chatMessages, eq(chatMessages.id, chatMessageParts.messageId))
          .innerJoin(mediaObjects, eq(mediaObjects.id, sql`${chatMessageParts.content}->>'mediaObjectId'`))
          .where(and(eq(chatMessages.threadId, caller.threadId), eq(chatMessages.accountId, accountId), eq(chatMessages.role, 'user'),
            eq(mediaObjects.accountId, accountId), eq(mediaObjects.status, 'ready'), isNull(mediaObjects.deletedAt),
            sql`${chatMessageParts.type} in ('file','image') AND ${mediaObjects.kind} IN ('audio','video','image')
              AND NOT EXISTS (SELECT 1 FROM editroom_materials b WHERE b.session_id=${editorId} AND b.media=${mediaObjects.id})`))
          .orderBy(sql`${chatMessages.orderIndex} DESC`, chatMessageParts.orderIndex).limit(64)
        const existing = new Set<string>()
        for (const { message, index, mediaObjectId, name } of available) {
          if (existing.has(mediaObjectId)) continue
          existing.add(mediaObjectId)
          attachments.push({ handle: message + ':' + index, name, mediaObjectId })
        }
      }
      const visible = editing || by === 'person'
      const before = command.action === 'read' ? command.eventBefore : undefined
      const history = await tx.execute(sql`SELECT seq, payload->'event' AS event ${eventScope}
        ${before ? sql`AND seq < ${before}` : sql``}
        ${overview ? sql`AND payload->'event'->>'action' IN ('export','footage')` : sql``}
        ${visible ? sql`` : sql`AND payload->'event'->>'action' NOT IN ('pickup','revise','decline')`}
        ORDER BY seq DESC LIMIT 41`)
      const current = history.slice(0, 40)
      const nextEventBefore = history.length > 40 ? Number(current.at(-1)!.seq) : undefined
      const publicEvents = current.reverse().map(row => row.event)
      if (!before && currentGoal && currentGoal !== handedGoal)
        publicEvents.push({ action: 'goal', result: 'Production goal changed: ' + currentGoal })
      const [handoffs] = await tx.execute(sql`SELECT count(*) AS n ${eventScope} AND payload->'event'->>'action'='handoff'`)
      return {
        goal: currentGoal ?? handedGoal,
        workStatus: status?.workStatus ?? 'working',
        paused: !!status?.paused,
        handoffs: Number(handoffs?.n), nextEventBefore,
        activeJobs: jobs.filter((j) => j.session_id === parentId && j.status === 'running').length,
        exporting: jobs.some((j) => j.session_id === editorId && j.status === 'running' && j.tool === 'render_final_cut'),
        pickups: [...records.values()].filter((p) => visible || !['pending', 'declined'].includes(p.state)),
        editorId,
        parentId,
        sourceCount: sources.length,
        sources: overview ? [] : sources.map(({ sourceId, name, hash, mediaObjectId, characters, text }) =>
          ({ sourceId, name, hash, mediaObjectId, characters: characters ?? text?.length ?? 0 })),
        document,
        versions: overview ? [] : documents.map((d) => d.version),
        events: publicEvents,
        ...page, attachments,
      }
    })

  // Jobs remain the durable source until the matching inbox receipt commits.
  // The scheduler can replay this after a restart or a missed provider notification.
  async function sync() {
    const pending = await db.execute(sql`
      with due as (
        select id from agent_session_jobs where room_sync_at <= now()
        order by room_sync_at,id limit 40 for update skip locked
      ), claimed as (
        update agent_session_jobs j set room_sync_at=now()+interval '1 minute'
        from due where j.id=due.id returning j.*
      )
      select e.id as editor, e.parent_session_id as parent, e.account_id as account, j.id as job,
        j.tool, j.status, j.result->'targets' as targets, j.args->>'pickupId' as pickup, j.settled_at, e.workspaces->'production'->'ref'->>'workflowId' as workflow,
        e.workspaces->'production'->'ref'->>'episodeId' as episode
      from claimed j left join agent_sessions e on j.account_id=e.account_id
        and e.agent_key='editroom' and e.deleted_at is null and j.settled_at >= e.created_at
        and ((j.session_id=e.parent_session_id and j.tool='generate_shot_videos')
          or (j.session_id=e.id and j.tool='render_final_cut'))
        and not exists (select 1 from agent_session_items i where i.session_id=e.id and i.kind='notice'
          and i.ref_id='room:receipt:'||j.id)`)
    const failed = new Set<string>()
    const failures: unknown[] = []
    for (const row of pending)
      try {
        if (!row.editor) continue
        const sessionId = String(row.editor),
          accountId = String(row.account)
        const key = 'room:receipt:' + String(row.job)
        const exporting = row.tool === 'render_final_cut'
        const committed = await db.transaction(async (tx) => {
          const target = exporting ? String(row.parent) : sessionId
          const editor = await repo.findSessionById(sessionId, tx)
          if (!editor || editor.accountId !== accountId) return
          if (!exporting) {
            const runs = z.array(z.object({ kind: z.string(), refId: z.string() })).parse(row.targets ?? [])
              .filter(t => t.kind === 'workflow_run').map(t => t.refId)
            await archiveMaterials(tx, { editorId: sessionId, accountId, workflowId: String(row.workflow),
              episodeId: String(row.episode) }, { runs })
          }
          const [cut] = exporting
            ? await tx.execute(sql`
          select c.id, c.output_media_object_id as media, c.timeline->'sourceEdit' as source, c.duration_ms as duration
          from jsonb_to_recordset(${JSON.stringify(row.targets ?? [])}::jsonb) as t(kind text,"refId" text)
          join media_compositions c on c.id=t."refId"
          join media_objects m on m.id=c.output_media_object_id and m.account_id=c.account_id
            and m.status='ready' and m.deleted_at is null and m.kind='video'
          where t.kind='composition'
            and c.account_id=${accountId} and c.workflow_id=${String(row.workflow)}
            and c.owner_ref=${'episode:' + String(row.episode)} and c.status='succeeded'
            and c.timeline->'sourceEdit' is not null limit 1`)
            : []
          const [diskFailure] = exporting && !cut
            ? await tx.execute(sql`
          select 1 from jsonb_to_recordset(${JSON.stringify(row.targets ?? [])}::jsonb) as t(kind text,"refId" text)
          join media_compositions c on c.id=t."refId"
          where t.kind='composition' and c.account_id=${accountId} and c.workflow_id=${String(row.workflow)}
            and c.owner_ref=${'episode:' + String(row.episode)} and c.error_code='MEDIA_COMPOSITION_NO_DISK' limit 1`)
            : []
          const outputs = exporting
            ? []
            : await tx.execute(sql`
          select jt."refId" as run, l.node_id as node, t.id as task, coalesce(t.status,jt.status) as status,
            (r.ordinality-1)::int as output,r.value->>'mediaObjectId' as media
          from jsonb_to_recordset(${JSON.stringify(row.targets ?? [])}::jsonb) as jt(kind text,"refId" text,status text)
          left join workflow_run_node_tasks l on l.workflow_run_id=jt."refId"
            and l.workflow_id=${String(row.workflow)}
          left join tasks t on t.id=l.task_id and t.account_id=${accountId}
          left join lateral jsonb_array_elements(t.output->'resources') with ordinality r(value,ordinality) on true
          where jt.kind='workflow_run'
          order by run,node,task,output`)
          const event = {
            ...(row.pickup ? { requestId: row.pickup } : {}),
            ...(exporting ? {} : { outputs: Array.from(outputs) }),
            action: exporting ? 'export' : 'footage',
            job: row.job,
            status: row.status,
            ...(cut ? { output: cut } : {}),
            result: exporting
              ? cut
                ? 'Export available. Verify the current edit version before delivery.'
                : diskFailure
                  ? 'MEDIA_COMPOSITION_NO_DISK: Insufficient server scratch space. Keep the finalized timeline. Do not request a pickup or retry until capacity is available.'
                  : 'No verified output for this export. Check the export failure before retrying. Do not request a pickup.'
              : 'Generation settled. Read the room for available takes. The timeline has not changed.',
          }
          const text = JSON.stringify(event)
          const written = await repo.appendItems(editor, [{ kind: 'notice', refId: key, payload: { event, text } }], tx)
          if (!written.length) return
          const owner = exporting ? await repo.findSessionById(target, tx) : editor
          if (!owner || owner.accountId !== accountId) return
          await notice(tx, target, key + ':notify', text)
          return true
        })
        if (committed) deps.publish?.(accountId, sessionId, exporting ? 'export' : 'footage')
      } catch (error) {
        failed.add(String(row.job))
        failures.push(error)
      }
    // A crash before acknowledgement replays safely against the durable notice key.
    const done = [...new Set(pending.map(row => String(row.job)).filter(job => !failed.has(job)))]
    if (done.length) await db.execute(sql`UPDATE agent_session_jobs SET room_sync_at=NULL WHERE id IN ${done}`)
    if (failures.length) throw new AggregateError(failures, 'Room synchronization failed')
  }
  return Object.assign(run, { sync })
}

export function roomRoutes(accounts: AccountsService, run: RoomPort) {
  return new Hono().post('/sessions/:sessionId/editroom', apiValidator('json', RoomRequestSchema), async (c) => {
    const { accountId } = await requireAuthActor(c, accounts)
    const { requestId, command } = c.req.valid('json')
    const sessionId = c.req.param('sessionId')
    const value = await run({ accountId, sessionId, idempotencyKey: sessionId + ':' + requestId }, command, 'person')
    return c.json(
      command.action === 'audio'
        ? AudioMeasurementSchema.parse(value)
        : command.action === 'materials' ? RoomMaterialsSchema.parse(value)
        : command.action === 'source'
          ? RoomSourceSchema.parse(value)
          : RoomResponseSchema.parse(value),
    )
  })
}
