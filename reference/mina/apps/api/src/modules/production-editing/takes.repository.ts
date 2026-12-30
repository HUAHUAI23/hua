import { sql } from 'drizzle-orm'
import { MediaObservationSchema, type Take, type Edit, type MediaObservation, type TakePage } from '@mina/contracts/modules/production/edit-protocol'
import type { MinaDbClient } from '../../db/client'
import type { EditingScope } from './editing.repository'
import { HttpError } from '../../lib/http/http-error'

export interface TakeNode {
  nodeId: string; shotId: string; order: number; digest: string
  currentTaskId?: string; currentResourceId?: string; currentIndex?: number
}
interface TakeRow {
  id: string; nodeId: string; taskId: string; mediaObjectId: string; createdAt: Date | string
  duration: string | number | null; metadata: Record<string, unknown> | null; inputDigest: string | null
  index: number; viewed: boolean; resourceId: string | null; outputIndex: number
  proxyId: string | null; spriteId: string | null; sprite: Take['sprite'] | null; missing: boolean
}
/** A page of task outputs, not one request per shot or per media object. */
export class TakesRepository {
  constructor(private readonly db: MinaDbClient) {}
  async list(scope: EditingScope, nodes: TakeNode[], options: { shotId?: string | undefined; cursor?: string | undefined; limit: number; currentOnly?: boolean }): Promise<TakePage> {
    let cursor: { at: string; id: string } | undefined
    if (options.cursor) {
      try { cursor = JSON.parse(Buffer.from(options.cursor, 'base64url').toString()) as typeof cursor; if (!cursor || !Number.isFinite(Date.parse(cursor.at)) || typeof cursor.id !== 'string') throw new Error() }
      catch { throw new HttpError(422, 'PRODUCTION_TAKE_CURSOR_INVALID', { fallbackMessage: 'This page has expired. Reload the materials.' }) }
    }
    const selected = nodes.filter(node => !options.shotId || node.shotId === options.shotId)
    if (!selected.length) return { items: [] as Take[] }
    const rows = await this.db.execute(sql`
      with node_spec as (select * from jsonb_to_recordset(${JSON.stringify(selected)}::jsonb) as n("nodeId" text, "currentTaskId" text, "currentResourceId" text, "currentIndex" int)),
      versions as (
        select distinct on (l.node_id, t.id) l.node_id, t.id as task_id, t.output, l.created_at, s.input_digest
        from workflow_run_node_tasks l join tasks t on t.id=l.task_id and t.account_id=${scope.accountId}
        join node_spec n on n."nodeId"=l.node_id
        left join workflow_run_node_states s on s.workflow_run_id=l.workflow_run_id and s.node_id=l.node_id
        where l.workflow_id=${scope.workflowId} and t.status='succeeded'
        order by l.node_id, t.id, l.created_at desc
      ), numbered as (select *, row_number() over (partition by node_id order by created_at, task_id)::int as take_index from versions),
      outputs as (
        select v.*, r.value as resource, (r.ordinality-1)::int as output_index
        from numbered v join node_spec n on n."nodeId"=v.node_id
        cross join lateral jsonb_array_elements(coalesce(v.output->'resources','[]'::jsonb)) with ordinality r(value, ordinality)
        where r.value->>'kind'='video' and r.value->>'mediaObjectId' is not null ${options.currentOnly ? sql`and v.task_id=n."currentTaskId" and (n."currentResourceId" is null or r.value->>'id'=n."currentResourceId") and (n."currentIndex" is null or r.ordinality-1=n."currentIndex")` : sql``}
      )
      select o.task_id || ':' || o.output_index::text as id, o.node_id as "nodeId", o.task_id as "taskId", o.resource->>'mediaObjectId' as "mediaObjectId", o.created_at as "createdAt",
        m.duration_seconds as duration, m.metadata, o.input_digest as "inputDigest", o.take_index as index, o.resource->>'id' as "resourceId", o.output_index as "outputIndex",
        exists(select 1 from media_viewings w where w.account_id=${scope.accountId} and w.media_object_id=m.id) as viewed,
        (m.id is null or m.status <> 'ready' or m.deleted_at is not null) as missing,
        p.id as "proxyId", b.id as "spriteId", b.metadata->'sprite' as sprite
      from outputs o left join media_objects m on m.id=o.resource->>'mediaObjectId' and m.account_id=${scope.accountId}
      left join lateral (select id from media_objects where parent_media_object_id=m.id and purpose='preview' and deleted_at is null and metadata->>'previewSpec'='edit-v1' and metadata->>'previewKind'='proxy' order by created_at desc limit 1) p on true
      left join lateral (select id, metadata from media_objects where parent_media_object_id=m.id and purpose='preview' and deleted_at is null and metadata->>'previewSpec'='edit-v1' and metadata->>'previewKind'='sprite' order by created_at desc limit 1) b on true
      ${cursor ? sql`where (o.created_at, o.task_id || ':' || o.output_index::text) < (${new Date(cursor.at).toISOString()}::timestamptz, ${cursor.id})` : sql``}
      order by o.created_at desc, id desc limit ${options.limit + 1}
    `)
    const spec = new Map(selected.map(node => [node.nodeId, node]))
    const all = (rows as unknown as TakeRow[]).map(row => {
      const node = spec.get(row.nodeId)!
      const duration = Number(row.duration), fps = Number(row.metadata?.fps)
      const current = row.taskId === node.currentTaskId && (!node.currentResourceId || row.resourceId === node.currentResourceId) && (node.currentIndex === undefined || row.outputIndex === node.currentIndex)
      return { id: row.id, shotId: node.shotId, nodeId: row.nodeId, taskId: row.taskId, mediaObjectId: row.mediaObjectId,
        index: Number(row.index), createdAt: new Date(row.createdAt).toISOString(), current, stale: Boolean(row.inputDigest && row.inputDigest !== node.digest), viewed: row.viewed,
        ...(duration > 0 ? { durationMs: Math.round(duration * 1000) } : {}), ...(fps > 0 ? { fps } : {}),
        ...(row.missing ? { missing: true } : {}),
        ...(row.proxyId ? { proxyMediaObjectId: row.proxyId } : {}), ...(row.spriteId ? { spriteMediaObjectId: row.spriteId } : {}), ...(row.sprite ? { sprite: row.sprite } : {}),
        ...(row.metadata?.reshoot ? { reshoot: row.metadata.reshoot as Take['reshoot'] } : {}) } satisfies Take
    })
    const items = all.slice(0, options.limit), last = items.at(-1)
    return { items, ...(all.length > options.limit && last ? { nextCursor: Buffer.from(JSON.stringify({ at: last.createdAt, id: last.id })).toString('base64url') } : {}) }
  }
  /** Per shot: how many takes were rendered and how many of them have been watched. One query for the state line. */
  async counts(scope: EditingScope, nodes: TakeNode[]): Promise<Map<string, { count: number; watched: number }>> {
    if (!nodes.length) return new Map()
    const rows = await this.db.execute(sql`
      with node_spec as (select * from jsonb_to_recordset(${JSON.stringify(nodes.map(node => ({ nodeId: node.nodeId })))}::jsonb) as n("nodeId" text)),
      outputs as (
        select distinct l.node_id, r.value->>'mediaObjectId' as media_id
        from workflow_run_node_tasks l join tasks t on t.id=l.task_id and t.account_id=${scope.accountId}
        join node_spec n on n."nodeId"=l.node_id
        cross join lateral jsonb_array_elements(coalesce(t.output->'resources','[]'::jsonb)) r(value)
        where l.workflow_id=${scope.workflowId} and t.status='succeeded' and r.value->>'kind'='video' and r.value->>'mediaObjectId' is not null
      )
      select o.node_id as "nodeId", count(*)::int as count,
        count(*) filter (where exists(select 1 from media_viewings w where w.account_id=${scope.accountId} and w.media_object_id=o.media_id))::int as watched
      from outputs o group by o.node_id
    `)
    const byNode = new Map((rows as unknown as Array<{ nodeId: string; count: number; watched: number }>).map(row => [row.nodeId, row]))
    return new Map(nodes.flatMap(node => {
      const row = byNode.get(node.nodeId)
      return row ? [[node.shotId, { count: Number(row.count), watched: Number(row.watched) }] as const] : []
    }))
  }

  /**
   * The latest observation of each whole material, at the viewing detail asked for (a quality
   * viewing is cached apart from an economy one). Materials never watched are absent.
   */
  async observations(scope: EditingScope, mediaIds: readonly string[], detail?: 'quality' | 'economy'): Promise<Map<string, MediaObservation>> {
    if (!mediaIds.length) return new Map()
    const rows = await this.db.execute(sql`
      select distinct on (w.media_object_id) w.media_object_id as "mediaObjectId", w.result
      from media_viewings w
      where w.account_id=${scope.accountId} and w.media_object_id in (select jsonb_array_elements_text(${JSON.stringify([...new Set(mediaIds)])}::jsonb))
        and w.range_from_ms=0 and w.density like 'scan:%' ${detail === undefined ? sql`` : detail === 'quality' ? sql`and w.density like '%:full'` : sql`and w.density not like '%:full'`}
      order by w.media_object_id, w.created_at desc
    `)
    return new Map((rows as unknown as Array<{ mediaObjectId: string; result: unknown }>).flatMap(row => {
      const parsed = MediaObservationSchema.safeParse(row.result)
      return parsed.success ? [[row.mediaObjectId, parsed.data] as const] : []
    }))
  }

  /**
   * A starting point, not a cut: the current take of every shot in storyboard order, one clip per
   * composition where the take's hard cuts were measured, so a composition can be dropped or
   * replaced on its own. The agent and the person decide what stays.
   */
  async draft(scope: EditingScope, nodes: TakeNode[]): Promise<Edit> {
    const { items } = await this.list(scope, nodes, { limit: 1024, currentOnly: true })
    const order = new Map(nodes.map(node => [node.shotId, node.order]))
    const observed = await this.observations(scope, items.map(take => take.mediaObjectId)).catch(() => new Map<string, MediaObservation>())
    const used = new Set<string>()
    return { mode: 'storyboard', clips: items.sort((a,b) => (order.get(a.shotId) ?? 0) - (order.get(b.shotId) ?? 0)).flatMap(take => {
      if (used.has(take.shotId) || take.missing || !take.durationMs) return []
      used.add(take.shotId)
      const source = { mediaObjectId: take.mediaObjectId, taskId: take.taskId, nodeId: take.nodeId }
      const cuts = (observed.get(take.mediaObjectId)?.cuts ?? []).map(cut => Math.round(cut * 1000)).filter(cut => cut > 0 && cut < take.durationMs!)
      const bounds = [0, ...cuts, take.durationMs!]
      if (bounds.length === 2) return [{ id: `clip_${take.shotId}`, shotId: take.shotId, take: source, in: 0, out: take.durationMs!, note: '', audio: 'keep' as const }]
      return bounds.slice(1).map((out, index) => ({ id: `clip_${take.shotId}_${index + 1}`, shotId: take.shotId, take: source, in: bounds[index]!, out, note: '', audio: 'keep' as const }))
    }) }
  }
}
