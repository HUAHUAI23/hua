import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ScratchSpace } from '../../lib/process/scratch'
import { EditingRepository } from '../../modules/production-editing/editing.repository'
import { EditingService } from '../../modules/production-editing/editing.service'
import { composeClips, probeClip } from '../../modules/media-compose/compose-engine'
import { measureAudio } from '../../modules/media-viewing/media-processing'
import { expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleAgentKernelRepository } from '../../modules/agent-kernel/agent-kernel.drizzle-repository'
import { createProductionEditing } from './production-editing'
import { roomSignals } from './room-signals'
import { createRoomPort } from './editroom'

test('one room per handoff, isolated thread, conflicting revisions, idempotent pickups and returns', async () => {
  const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL!)
  const schema = 'room_' + crypto.randomUUID().replaceAll('-', '')
  const admin = postgres(url.toString(), { max: 1, onnotice() {} })
  await admin.unsafe(`create schema "${schema}"`)
  url.searchParams.set('search_path', schema)
  const client = postgres(url.toString(), { max: 8, onnotice() {} })
  try {
    await createSchemaTables(client, [
      'chat_threads',
      'chat_messages',
      'chat_message_parts',
      'agent_sessions',
      'agent_objectives',
      'agent_outbox',
      'agent_session_items',
      'agent_tool_calls',
      'agent_session_jobs',
      'agent_session_gates',
      'agent_job_targets',
      'media_compositions',
      'story_documents',
      'story_document_revisions',
      'workflow_run_node_tasks',
      'tasks',
      'media_objects',
      'canvas_media_references',
    ])
    const db = drizzle({ client }) as MinaDbClient
    const repository = new DrizzleAgentKernelRepository(db)
    await client`insert into chat_threads (id,account_id,purpose) values ('t','a','agent_session')`
    const production = await repository.createSession({
      id: 'p',
      threadId: 't',
      accountId: 'a',
      userId: 'u',
      agentKey: 'aigc',
      agentVersion: 4,
      workMode: 'task',
      workGoal: 'Keep the ending',
      autonomy: 'checkpoint',
      settings: { editing: 'advanced' },
    })
    await repository.updateSession('p', {
      workspaces: { production: { ref: { projectId: 'pr', episodeId: 'ep', workflowId: 'wf' } } },
    })
    const editing = new EditingService(new EditingRepository(db))
    const { port } = createProductionEditing({ db, editing } as Parameters<typeof createProductionEditing>[0], async () => undefined)
    const reviewSession = { sessionId: 'p', accountId: 'a', userId: 'u', locale: 'en' as const, settings: { reviewRounds: 1 } }
    const ids = Array.from({ length: 100 }, (_, i) => String(i))
    for (let offset = 0; offset < 100; offset += 16) {
      const key = 'page-' + offset
      await client`insert into agent_tool_calls(id,session_id,objective_id,call_id,name,args_hash,idempotency_key)
        values (${key},'p',${production.activeObjectiveId!},${key},'review_shots','hash',${key})`
      const page = { scope: 'look', offset, ids: ids.slice(offset, offset + 16) }
      expect(await port.round(reviewSession, key, 'review', 'reserve', undefined, page)).toMatchObject({ allowed: true, used: 1 })
    }
    expect(
      await port.round(reviewSession, 'duplicate', 'review', undefined, undefined, {
        scope: 'look',
        offset: 16,
        ids: ids.slice(16, 32),
      }),
    ).toMatchObject({ allowed: false, used: 1 })
    const workspace = { projectId: 'pr', episodeId: 'ep', workflowId: 'wf' }
    const sample = {
      baseVersion: 0,
      state: 'draft' as const,
      edit: {
        mode: 'free' as const,
        clips: [{ id: 'c', in: 0, out: 1000, take: { mediaObjectId: 'outside' }, audio: 'keep' as const, note: '' }],
      },
    }
    await expect(port.save(reviewSession, workspace, sample, 'person', 'a')).rejects.toThrow('Open the editing room')
    await expect(
      port.save(
        { ...reviewSession, settings: { editing: 'advanced', editingOwner: 'editor' } },
        workspace,
        sample,
        'person',
        'b',
      ),
    ).rejects.toThrow('Refresh the room')
    const [message] = await repository.appendItems(production, [
      {
        kind: 'user',
        refId: 'm',
        payload: {
          objectiveId: production.activeObjectiveId,
          text: '甲'.repeat(99998) + '结局',
        },
      },
    ])
    const sent: Array<[string, string]> = []
    const publish = roomSignals(db, (thread, kind) => sent.push([thread, kind]))
    const pending: Promise<void>[] = []
    const done = { status: 'succeeded', videoMediaObjectId: 'first' }
    let shots: { status: string; videoMediaObjectId?: string }[] = []
    let audioPath = ''
    const run = createRoomPort(db, {
      measureAudio: async (account, id) => {
        expect([account, id]).toEqual(['a', 'sound'])
        return measureAudio(audioPath)
      },
      overview: async () => ({ shots }),
      publish: (account, origin, kind) => pending.push(publish(account, origin, kind)),
      repository,
      runner: {
        createConversation: async () => {
          const threadId = crypto.randomUUID()
          await client`insert into chat_threads (id,account_id,purpose) values (${threadId},'a','agent_session')`
          return { threadId }
        },
      },
    })
    const parent = { accountId: 'a', sessionId: 'p', idempotencyKey: 'h' }
    const handoff = () => run(parent, { action: 'handoff' }, 'person') as Promise<{ editorId: string }>
    for (shots of [[], [done, { status: 'running' }], [done, { status: 'failed' }], [done, { status: 'succeeded' }]]) {
      await expect(handoff()).rejects.toThrow('Finish every storyboard video')
      await expect(run(parent, { action: 'handoff' }, 'agent')).rejects.toThrow('Finish every storyboard video')
    }
    expect(await client`select id from chat_threads`).toHaveLength(1)
    expect(await client`select id from agent_sessions`).toHaveLength(1)
    expect(await client`select id from agent_outbox`).toHaveLength(0)
    expect(sent).toHaveLength(0)
    shots = [done, { status: 'succeeded', videoMediaObjectId: 'second' }]
    const [a, b] = await Promise.all([handoff(), handoff()])
    shots = [done, { status: 'running' }]
    expect(a.editorId).toBe(b.editorId)
    await Promise.all(pending)
    const thread = (await repository.findSessionById(a.editorId))!.threadId
    expect(sent).toContainEqual(['t', 'room.handoff'])
    expect(sent).toContainEqual([thread, 'room.handoff'])
    sent.length = 0
    await publish('foreign', a.editorId, 'write')
    expect(sent).toHaveLength(0)
    await publish('a', a.editorId, 'job', true)
    expect(sent).toEqual([['t', 'room.job']])
    await publish('a', 'p', 'gate', true)
    expect(sent.at(-1)).toEqual([thread, 'room.gate'])
    const editor = { ...parent, sessionId: a.editorId, idempotencyKey: 'w' }
    expect(
      await run(editor, { action: 'source', sourceId: String(message!.seq), offset: 99998, limit: 2 }, 'agent'),
    ).toMatchObject({ text: '结局', total: 100000 })
    expect(JSON.stringify((await repository.listItems(editor.sessionId, 0)).map(i => i.payload))).not.toContain('甲'.repeat(10000))
    expect((await repository.findSessionById(editor.sessionId))?.threadId).not.toBe('t')
    await run(editor, { action: 'write', baseVersion: 1, text: 'Shorten the opening' }, 'person')
    await expect(
      run({ ...editor, idempotencyKey: 'w2' }, { action: 'write', baseVersion: 1, text: 'Old' }, 'agent'),
    ).rejects.toThrow()
    await expect(run({ ...editor, accountId: 'other' }, { action: 'read' }, 'agent')).rejects.toThrow()
    for (let i = 0; i < 2; i++)
      await run({ ...editor, idempotencyKey: 'q' }, { action: 'pickup', request: 'A wider shot' }, 'agent')
    const approve = { action: 'confirm', items: [{ requestId: 'room:event:q', revision: 1 }] } as const
    expect(await run(parent, { action: 'read' }, 'agent')).toMatchObject({ pickups: [] })
    expect((await repository.listItems('p', 0)).filter((i) => i.kind === 'notice')).toHaveLength(0)
    await expect(run(editor, { ...approve, items: [...approve.items] }, 'agent')).rejects.toThrow()
    await expect(run(parent, { action: 'return', requestId: 'room:event:q', result: 'early' }, 'agent')).rejects.toThrow()
    for (let i = 0; i < 2; i++)
      await run({ ...editor, idempotencyKey: 'confirm' }, { ...approve, items: [...approve.items] }, 'person')
    await run({ ...parent, idempotencyKey: 'r' }, { action: 'return', requestId: 'room:event:q', result: 'Declined' }, 'agent')
    expect((await repository.listItems('p', 0)).filter((item) => item.kind === 'notice')).toHaveLength(1)
    expect(await client`select * from agent_outbox`).toHaveLength(4)
    await client`insert into media_objects(id,account_id,kind,status,bucket,storage_key,url,origin,purpose,retention)
      values ('old','a','video','ready','b','v1','local','system_generated','original','permanent'),
             ('cut','a','video','ready','b','v2','local','system_generated','original','permanent')`
    await client`insert into tasks(id,account_id,kind,mode,provider,model,status,config,estimated_cost,usage_metric,estimated_usage_amount,output)
      values ('take','a','video','text','test','test','succeeded','{}',0,'time',0,'{"resources":[{"kind":"video","mediaObjectId":"old"}]}')`
    await client`insert into workflow_run_node_tasks(id,workflow_id,workflow_run_id,node_id,task_id)
      values ('link','wf','run','node','take')`
    await expect(
      run({ ...editor, idempotencyKey: 'w2b' }, { action: 'cancel', requestId: 'room:event:q' }, 'person'),
    ).rejects.toThrow()
    await run({ ...editor, idempotencyKey: 'retry' }, { action: 'pickup', request: 'Try again', prior: 'room:event:q' }, 'person')
    await run(
      { ...editor, idempotencyKey: 'confirm2' },
      { action: 'confirm', items: [{ requestId: 'room:event:retry', revision: 1 }] },
      'person',
    )
    await run({ ...editor, idempotencyKey: 'withdraw' }, { action: 'cancel', requestId: 'room:event:retry' }, 'person')
    await expect(
      run({ ...parent, idempotencyKey: 'late' }, { action: 'return', requestId: 'room:event:retry', result: 'late' }, 'agent'),
    ).rejects.toThrow()
    await client`insert into agent_session_jobs(id,session_id,account_id,call_id,pack,tool,title,status,settled_at)
      values ('j','p','a','call','production','generate_shot_videos','New footage','running',null),
        ('export',${editor.sessionId},'a','render','production','render_final_cut','Cut','running',null)`
    await client`update agent_session_jobs set args='{"pickupId":"room:event:retry"}' where id='j'`
    await client`insert into agent_job_targets(kind,ref_id,job_id,session_id,status) values ('workflow_run','run','j','p','succeeded')`
    await client`insert into media_compositions(id,account_id,owner_ref,workflow_id,status,timeline,output_media_object_id)
      values ('c','a','episode:ep','wf','succeeded','{"sourceEdit":{"version":4,"documentId":"doc","hash":"h"}}','cut')`
    await client`insert into agent_job_targets(kind,ref_id,job_id,session_id,status)
      values ('composition','c','export',${editor.sessionId},'succeeded')`
    await repository.completeJob('j', { status: 'partial', result: { summary: 'one take' }, timestamp: new Date().toISOString() })
    await repository.completeJob('export', {
      status: 'succeeded',
      result: { summary: 'rendered' },
      timestamp: new Date().toISOString(),
    })
    expect(await client`select * from agent_job_targets`).toHaveLength(0)
    await Promise.all([run.sync(), run.sync()])
    expect(await client`select id from agent_session_jobs where room_sync_at is not null`).toHaveLength(0)
    await client`delete from workflow_run_node_tasks`
    await run.sync()
    expect(await run(editor, { action: 'read' }, 'agent')).toMatchObject({
      media: [{ task: 'take', media: 'old', missing: false }],
    })
    expect(await client`select * from agent_outbox where session_id='p' and event_key like '%:pickup'`).toHaveLength(2)
    expect(
      await client`select * from agent_outbox where session_id=${editor.sessionId} and event_key='room:receipt:j:notify'`,
    ).toHaveLength(1)
    const batch = (await repository.listItems(editor.sessionId, 0)).find((item) => item.refId === 'room:receipt:j')
    expect(batch?.payload.event).toMatchObject({
      requestId: 'room:event:retry',
      outputs: [{ run: 'run', task: 'take', output: 0, media: 'old' }],
    })
    const receipts = (await repository.listItems('p', 0)).filter((item) => item.refId === 'room:receipt:export:notify')
    expect(receipts).toHaveLength(1)
    await client`insert into agent_session_jobs(id,session_id,account_id,call_id,pack,tool,title,status)
      values ('disk',${editor.sessionId},'a','render2','production','render_final_cut','Cut','running')`
    await client`insert into media_compositions(id,account_id,owner_ref,workflow_id,status,timeline,error_code)
      values ('c2','a','episode:ep','wf','failed','{}','MEDIA_COMPOSITION_NO_DISK')`
    await client`insert into agent_job_targets(kind,ref_id,job_id,session_id,status)
      values ('composition','c2','disk',${editor.sessionId},'failed')`
    await repository.completeJob('disk', { status: 'failed', result: { summary: 'failed' }, timestamp: new Date().toISOString() })
    await Promise.all([run.sync(), run.sync()])
    const failures = (await repository.listItems('p', 0)).filter(item => item.refId === 'room:receipt:disk:notify')
    expect(failures).toHaveLength(1)
    expect(failures[0]?.payload.text).toContain('MEDIA_COMPOSITION_NO_DISK')
    await repository.ensureObjective({ sessionId: 'p', accountId: 'a', goal: 'New ending' })
    await repository.appendItems(production, [
      { kind: 'user', refId: 'addition', payload: { objectiveId: production.activeObjectiveId, text: 'Use audio B' } },
    ])
    const changed = await handoff()
    expect(changed).toMatchObject({ editorId: editor.sessionId, document: { version: 2, text: 'Shorten the opening' } })
    await handoff()
    expect(
      await client`select * from agent_outbox where session_id=${editor.sessionId} and event_key like 'room:context:%'`,
    ).toHaveLength(1)
    const cmd = (key: string, command: Parameters<typeof run>[1]) => run({ ...editor, idempotencyKey: key }, command, 'person')
    await cmd('first', { action: 'pickup', request: 'old request' })
    await cmd('second', { action: 'pickup', request: 'other request' })
    await cmd('mod', { action: 'revise', requestId: 'room:event:first', revision: 1, request: 'new request' })
    const batchConfirm = [
      { requestId: 'room:event:second', revision: 1 },
      { requestId: 'room:event:first', revision: 1 },
    ]
    await expect(cmd('batch', { action: 'confirm', items: batchConfirm })).rejects.toThrow()
    expect(JSON.stringify(await run(parent, { action: 'read' }, 'agent'))).not.toContain('other request')
    batchConfirm[1]!.revision = 2
    await cmd('batch', { action: 'confirm', items: batchConfirm })
    await run(
      { ...parent, idempotencyKey: 'ask' },
      { action: 'question', requestId: 'room:event:first', text: 'Which scene?' },
      'agent',
    )
    await cmd('answer', { action: 'reply', requestId: 'room:event:first', revision: 4, text: 'Scene 3' })
    const report = JSON.stringify(await run(parent, { action: 'read' }, 'agent'))
    expect(report).toContain('Scene 3')
    expect(report).toContain('new request')
    expect(report).not.toContain('old request')
    await cmd('declined', { action: 'pickup', request: 'private idea' })
    await cmd('no', { action: 'decline', requestId: 'room:event:declined', revision: 1 })
    expect(JSON.stringify(await run(parent, { action: 'read' }, 'agent'))).not.toContain('private idea')
    await Promise.all(pending)
    for (const kind of ['write', 'pickup', 'confirm', 'reply', 'footage', 'export']) {
      expect(sent).toContainEqual(['t', 'room.' + kind])
      expect(sent).toContainEqual([thread, 'room.' + kind])
    }
    expect(sent.filter(([id, kind]) => id === thread && kind === 'room.footage')).toHaveLength(1)
    const after = await repository.listItems(editor.sessionId, 0)
    const context = after.filter((i) => i.refId?.startsWith('room:context:') && i.payload.sources)
    expect(context).toHaveLength(1)
    expect(context[0]!.payload.sources).toMatchObject([{ text: 'New ending' }, { text: 'Use audio B' }])
    expect(JSON.parse(String(receipts[0]!.payload.text))).toMatchObject({ output: { media: 'cut', source: { version: 4 } } })
    await client`insert into chat_messages(id,thread_id,account_id,role,order_index) values ('attachment',${thread},'a','user',1)`
    await client`insert into chat_message_parts(id,message_id,type,order_index,content) values ('part','attachment','file',1,
      '{"type":"file","mediaObjectId":"sound","name":"ambient.mp3","mimeType":"audio/mpeg"}')`
    await client`insert into media_objects(id,account_id,kind,status,bucket,storage_key,url,origin,purpose,retention)
      values ('sound','a','audio','ready','b','sound','local','user_upload','chat_attachment','permanent')`
    await repository.appendItems({ id: editor.sessionId, accountId: 'a' }, [{ kind: 'user', refId: 'attachment',
      payload: { attachments: [{ handle: 'attachment:1', kind: 'file', name: 'ambient.mp3' }] } }])
    expect(await cmd('check', { action: 'read' })).toMatchObject({ attachments: [{ handle: 'attachment:1', mediaObjectId: 'sound' }] })
    const { roomTools } = await import('../../modules/agent-capabilities/editing/room-tools')
    const importer = roomTools(run).find(tool => tool.name === 'import_attachment')!
    const importContext = { ...editor, idempotencyKey: 'import', attachment: async (handle: string) =>
      handle === 'attachment:1' ? { ref: 'sound', kind: 'file', name: 'ambient.mp3' } : undefined } as never
    expect(await importer.execute(importContext, { handle: 'foreign:1' })).toMatchObject({ status: 'error' })
    for (let i = 0; i < 2; i++)
      expect(await importer.execute(importContext, { handle: 'attachment:1' })).toMatchObject({ status: 'ok', data: { mediaObjectId: 'sound' } })
    const room = await cmd('check2', { action: 'read' }) as { media: Array<{ media: string }> }
    expect(room).toMatchObject({ attachments: [] })
    expect(room.media.filter(m => m.media === 'sound')).toMatchObject([{ kind: 'audio', name: 'ambient.mp3' }])
    expect(importer.parameters.safeParse({ mediaObjectId: 'sound' }).success).toBe(false)
    expect(roomTools(run).find(tool => tool.name === 'propose_pickup')!.parameters.safeParse({ type: 'upload', request: 'import' }).success).toBe(false)
    // Exercise the real edit lock, media references, timeline and FFmpeg. Use
    // generated test signals so the entire round trip works without a provider.
    const scratch = new ScratchSpace(tmpdir(), 256 * 1024 ** 2, true)
    await scratch.use('mina-compose-', 136 * 1024 ** 2, async ({ path }) => {
      const file = (id: string) => join(path, id + (id === 'sound' ? '.wav' : '.mp4'))
      const ff = (...args: string[]) => execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', ...args])
      audioPath = file('sound')
      ff('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', audioPath)
      const observation = await cmd('listen', { action: 'audio', mediaObjectId: 'sound' })
      expect(observation).toMatchObject({ durationMs: 1000 })
      ff('-f', 'lavfi', '-i', 'color=red:s=160x90:r=30:d=1', file('old'))
      await client`update media_objects set duration_seconds=1 where id in ('old','sound')`
      const writer = { ...reviewSession, sessionId: editor.sessionId, settings: { editing: 'advanced' as const, editingOwner: 'editor' as const } }
      const timeline = (mediaObjectId: string) => ({
        mode: 'free' as const,
        clips: [{ ...sample.edit.clips[0]!, take: { mediaObjectId } }],
        audioRegions: [{ id: 'amb', trackId: 'soundtrack', mediaObjectId: 'sound', startMs: 0,
          sourceInMs: 0, sourceOutMs: 1000, gainDb: -3, fadeInMs: 50, fadeOutMs: 50, mute: false }],
      })
      expect(await port.save(writer, workspace, { baseVersion: 0, state: 'draft', edit: timeline('old') }, 'agent', 'rough'))
        .toMatchObject({ current: { version: 1 } })
      await run({ ...editor, idempotencyKey: 'retake' }, { action: 'pickup', type: 'regenerate', request: 'Replace opening shot' }, 'agent')
      await cmd('accept', { action: 'confirm', items: [{ requestId: 'room:event:retake', revision: 1 }] })
      ff('-f', 'lavfi', '-i', 'color=blue:s=160x90:r=30:d=1', file('new'))
      await client`insert into media_objects(id,account_id,kind,status,bucket,storage_key,url,origin,purpose,retention,duration_seconds)
        values ('new','a','video','ready','b','retake','local','system_generated','original','permanent',1)`
      await client`insert into tasks(id,account_id,kind,mode,provider,model,status,config,estimated_cost,usage_metric,estimated_usage_amount,output)
        values ('take2','a','video','text','test','test','succeeded','{}',0,'time',0,'{"resources":[{"kind":"video","mediaObjectId":"new"}]}')`
      await client`insert into workflow_run_node_tasks(id,workflow_id,workflow_run_id,node_id,task_id)
        values ('link2','wf','run2','node2','take2')`
      await run({ ...parent, idempotencyKey: 'deliver' }, { action: 'return', requestId: 'room:event:retake', outcome: 'fulfilled', result: 'take2' }, 'agent')
      const delivered = await cmd('refresh', { action: 'read' }) as { media: Array<{ media: string }> }
      expect(delivered.media.map(row => row.media)).toContain('new')
      const revised = await port.save(writer, workspace, { baseVersion: 1, state: 'draft', edit: timeline('new') }, 'agent', 'replace')
      expect(revised).toMatchObject({ current: { version: 2 } })
      await port.finalize(writer, workspace, 2, 'person')
      const cut = await editing.export({ ...workspace, accountId: 'a' })
      expect(cut.clips[0]!.mediaObjectId).toBe('new')
      const output = file('export')
      await composeClips(cut.clips.map(clip => ({ ...clip, path: file(clip.mediaObjectId) })), output,
        { workDir: path, layers: cut.audioRegions!.map(layer => ({ ...layer, path: file(layer.mediaObjectId) })) })
      expect(await probeClip(output)).toMatchObject({ width: 160, height: 90, audioCodec: 'aac', videoCodec: 'h264' })
      expect((await measureAudio(output)).peakDb!).toBeGreaterThan(-30)
      const rgb = ff('-i', output, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-')
      expect(rgb[2]!).toBeGreaterThan(220)
      expect(rgb[0]!).toBeLessThan(30)
    })
    expect(scratch.reservedBytes).toBe(0)
    await client`insert into editroom_materials(session_id,media)
      select ${editor.sessionId}, 'missing-'||i from generate_series(1,50) i`
    const head = await cmd('page', { action:'read' }) as { media: unknown[]; nextMediaBefore: number; mediaCount: number }
    expect(head.media).toHaveLength(48)
    const tail = await cmd('page2', { action:'materials', before: head.nextMediaBefore }) as { media: unknown[] }
    expect(tail.media).toHaveLength(head.mediaCount - 48)
    await expect(run(editor, { action: 'audio', mediaObjectId: 'cut' }, 'person')).rejects.toThrow()
    const summary = await run(parent, { action: 'read', overview: true }, 'person')
    expect(summary).toMatchObject({ media: [], mediaCount: head.mediaCount, sources: [] })
    await client`insert into agent_session_jobs(id,session_id,account_id,call_id,pack,tool,title,status,settled_at,room_sync_at,result)
      values ('broken','p','a','bad','production','generate_shot_videos','bad','failed',now(),now(),'{"targets":[null]}'),
        ('good','p','a','ok','production','generate_shot_videos','ok','failed',now(),now(),'{"targets":[]}')`
    await expect(run.sync()).rejects.toThrow('Room synchronization failed')
    expect(await client`select id from agent_session_jobs where room_sync_at>now()`).toMatchObject([{ id:'broken' }])
    expect(await client`select seq from agent_session_items where ref_id='room:receipt:good'`).toHaveLength(1)
    await client`update agent_session_jobs set result='{"targets":[]}', room_sync_at=now() where id='broken'`
    await run.sync()
    expect(await client`select seq from agent_session_items where ref_id='room:receipt:broken'`).toHaveLength(1)
    const { upgradeAgentExecution } = await import('../../db/upgrade-agent-execution')
    await repository.appendItems({ id: editor.sessionId, accountId: 'a' }, [{ kind: 'notice', refId: 'room:take:legacy',
      payload: { archived: { media: 'old', task: 'legacy', node: 'prior', output: 0 } } }])
    await upgradeAgentExecution(client)
    await upgradeAgentExecution(client)
    expect(await client`select media from editroom_materials where task='legacy'`).toMatchObject([{ media: 'old' }])
    expect(await client`select id from agent_session_jobs where room_sync_at is not null`).toHaveLength(0)
    const { preserveRoomMessages } = await import('./editroom-index')
    await preserveRoomMessages(db, ['t'])
    await client`delete from agent_session_items where session_id='p' and kind='user'`
    expect(await run(editor, { action: 'source', sourceId: String(message!.seq), offset: 99998, limit: 2 }, 'agent'))
      .toMatchObject({ text: '结局', total: 100000 })
    await Promise.all(pending)
  } finally {
    await client.end()
    await admin.unsafe(`drop schema "${schema}" cascade`)
    await admin.end()
  }
}, 30_000)
