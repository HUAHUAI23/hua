import { sql } from 'drizzle-orm'
import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import type { EditingRoom } from '@mina/contracts/modules/production/edit-protocol'

type Room = { editorId: string; accountId: string; workflowId: string; episodeId: string }

// A surviving child must keep the exact handoff after its parent conversation is purged.
// Materialize only at this boundary. Repeating this after a failed purge is harmless.
export async function preserveRoomMessages(db: MinaDbClient, threads: readonly string[]) {
  if (!threads.length) return
  await db.execute(sql`
    WITH originals AS (
      SELECT i.session_id, i.seq, jsonb_agg(
        CASE WHEN m.seq IS NULL THEN s.value ELSE (s.value-'messageSeq') ||
          jsonb_build_object('text',m.payload->'text') END ORDER BY s.ord) AS sources
      FROM agent_sessions p JOIN agent_sessions e ON e.parent_session_id=p.id AND e.account_id=p.account_id
      JOIN agent_session_items i ON i.session_id=e.id AND i.kind='notice'
      CROSS JOIN LATERAL jsonb_array_elements(i.payload->'sources') WITH ORDINALITY s(value,ord)
      LEFT JOIN agent_session_items m ON m.session_id=p.id AND m.kind='user' AND m.seq=(s.value->>'messageSeq')::int
      WHERE p.thread_id IN ${[...threads]} AND e.agent_key='editroom' AND e.thread_id NOT IN ${[...threads]}
        AND (i.ref_id='room:brief:1' OR i.ref_id LIKE 'room:context:%')
      GROUP BY i.session_id, i.seq HAVING count(m.seq)>0
    )
    UPDATE agent_session_items i SET payload=jsonb_set(i.payload,'{sources}',o.sources)
      FROM originals o WHERE i.session_id=o.session_id AND i.seq=o.seq`)
}

// Change the bin and pin the underlying objects in the same transaction as delivery.
export async function archiveMaterials(tx: MinaDbTransaction, room: Room,
  input: { runs?: string[]; uploads?: { mediaObjectId?: string | undefined; name?: string | undefined }[]; history?: boolean }) {
  const { editorId, accountId, workflowId, episodeId } = room
  if (input.history || input.runs?.length) {
    await tx.execute(sql`
      WITH inserted AS (
        INSERT INTO editroom_materials(session_id, media, task, node, output)
        SELECT ${editorId}::text, r.value->>'mediaObjectId', t.id, l.node_id, (r.ordinality-1)::int
        FROM workflow_run_node_tasks l JOIN tasks t ON t.id=l.task_id AND t.account_id=${accountId}
        CROSS JOIN LATERAL jsonb_array_elements(t.output->'resources') WITH ORDINALITY r(value,ordinality)
        WHERE l.workflow_id=${workflowId} AND t.status='succeeded'
          ${input.history ? sql`` : sql`AND l.workflow_run_id IN ${input.runs!}`}
          AND r.value->>'kind' IN ('video','audio','image') AND r.value->>'mediaObjectId' IS NOT NULL
        ORDER BY t.created_at,t.id,l.node_id,r.ordinality ON CONFLICT DO NOTHING RETURNING media
      )
      INSERT INTO canvas_media_references(workflow_id,node_id,media_object_id)
        SELECT ${workflowId}, ${'edit:' + episodeId}, m.id FROM inserted i JOIN media_objects m ON m.id=i.media
        WHERE m.account_id=${accountId} AND m.status='ready' AND m.deleted_at IS NULL
        ON CONFLICT DO NOTHING`)
  }
  if (input.uploads?.length) {
    await tx.execute(sql`INSERT INTO editroom_materials(session_id, media, name)
      SELECT DISTINCT ON (m.id) ${editorId}, m.id, u.name
      FROM jsonb_to_recordset(${JSON.stringify(input.uploads.map(({ mediaObjectId, name }) => ({ media: mediaObjectId, name })))}::jsonb)
        AS u(media text, name text)
      JOIN media_objects m ON m.id=u.media AND m.account_id=${accountId} AND m.kind IN ('video','audio','image')
      ON CONFLICT (session_id,media,task,node,output) DO UPDATE SET name=excluded.name
        WHERE excluded.name IS NOT NULL AND excluded.name IS DISTINCT FROM editroom_materials.name`)
  }
}

export async function materialCount(tx: MinaDbTransaction, editorId: string) {
  const [count] = await tx.execute(sql`SELECT count(*)::int AS n FROM editroom_materials WHERE session_id=${editorId}`)
  return Number(count?.n)
}

export async function materialPage(tx: MinaDbTransaction, room: Room, before?: number, added?: string) {
  const size = 48
  const rows = await tx.execute<EditingRoom['media'][number] & { id: string }>(sql`
    WITH page AS MATERIALIZED (
      SELECT * FROM editroom_materials WHERE session_id=${room.editorId}
        ${before ? sql`AND id < ${before}` : sql``} ORDER BY id DESC LIMIT ${size + 1}
    ), offsets AS MATERIALIZED (
      SELECT first.node, (SELECT count(*) FROM editroom_materials v
        WHERE v.session_id=${room.editorId} AND v.node=first.node AND v.id<first.id) AS n
      FROM (SELECT node, min(id) AS id FROM page GROUP BY node) first
    )
    SELECT b.id, b.media, (o.n + row_number() OVER (PARTITION BY b.node ORDER BY b.id))::int AS version,
      nullif(b.task,'') AS task, nullif(b.node,'') AS node, nullif(b.output,-1) AS output,
      b.name, m.kind, m.duration_seconds::float AS duration, m.id IS NULL AS missing
    FROM page b JOIN offsets o ON o.node=b.node LEFT JOIN media_objects m ON m.id=b.media AND m.account_id=${room.accountId}
      AND m.status='ready' AND m.deleted_at IS NULL ORDER BY b.id DESC`)
  const page = rows.slice(0, size)
  // An idempotent re-import can refer to an earlier page.
  const extra = added && !page.some(row => row.media === added) ? await tx.execute(sql`
    SELECT b.media, null::text AS task, null::text AS node, null::integer AS output, b.name,
      m.kind, m.duration_seconds::float AS duration, false AS missing
    FROM editroom_materials b JOIN media_objects m ON m.id=b.media AND m.account_id=${room.accountId}
      AND m.status='ready' AND m.deleted_at IS NULL
    WHERE b.session_id=${room.editorId} AND b.media=${added} AND b.task=''`) : []
  return {
    ...(!before ? { mediaCount: await materialCount(tx, room.editorId) } : {}),
    ...(rows.length > size ? { nextMediaBefore: Number(page.at(-1)!.id) } : {}),
    media: [...extra, ...page.reverse()].map(({ id: _id, name, ...row }) => ({ ...row, ...(name ? { name } : {}) })),
  }
}
