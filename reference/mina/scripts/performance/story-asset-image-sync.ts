import postgres from '../../apps/api/node_modules/postgres'
import { drizzle } from '../../apps/api/node_modules/drizzle-orm/postgres-js'
import { createSchemaTables } from '../../apps/api/src/test/db/create-schema-tables'
import type { MinaDbClient } from '../../apps/api/src/db/client'
import { StoryAssetImageSyncStore } from '../../apps/api/src/modules/story-assets/story-asset-image-sync.store'

if (process.env.MINA_OFFLINE_TEST !== 'true' || !process.env.MINA_POSTGRES_TEST_DATABASE_URL) throw new Error('Use scripts/test-offline.py.')
const schemaName = `image_sync_probe_${crypto.randomUUID().replaceAll('-', '')}`
const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL)
const admin = postgres(url.toString(), { max: 1, prepare: false, onnotice() {} })
url.searchParams.set('search_path', schemaName)
const client = postgres(url.toString(), { max: 2, prepare: false, onnotice() {} })
try {
  await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
  await createSchemaTables(client, ['accounts', 'story_assets', 'story_asset_variants', 'story_asset_images', 'tasks',
    'workflows', 'workflow_runs', 'workflow_run_node_states', 'story_asset_image_sync_jobs'])
  const owner = `account_${crypto.randomUUID()}`, asset = `story_asset_${crypto.randomUUID()}`, variant = `story_asset_variant_${crypto.randomUUID()}`
  await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES(${owner},'probe','Probe','probe')`
  await client`INSERT INTO story_assets(id,account_id,scope_type,scope_id,asset_type,name,ref_key) VALUES(${asset},${owner},'workflow','probe','character','Hero','char_hero')`
  await client`INSERT INTO story_asset_variants(id,story_asset_id,account_id,ref_key,state_key,title) VALUES(${variant},${asset},${owner},'var_hero-base','base','Base')`
  const profile = { renderKey: 'identity_anchor', sourceRevision: 'asset-v1-1ak4z1w', styleRevision: 'style-v1-1l0kalh', tags: ['identity_anchor'],
    description: '角色林枫，二十八岁，身材修长，肩背挺拔，短黑发，面部轮廓清晰，眼神克制冷静。穿深蓝色工作夹克、灰色衬衫和黑色长裤，衣物有自然磨损，双手自然下垂。站立全身参考图，正面略偏侧，面部细节清楚，保持身份特征、体态比例、服装材质和颜色一致。背景简洁，无道具遮挡，不添加文字、水印和额外人物。画面采用自然光，细腻真实的皮肤纹理，柔和的阴影和稳定的镜头视角，用于后续分镜中的角色连续性参考。' }
  const rows = 100_000
  await client`INSERT INTO story_asset_image_sync_jobs(account_id,run_id,node_id,task_id,asset_id,variant_id,render_key,profile,
    selection_version,is_primary,eligible,status,reason,updated_at)
    SELECT ${owner},'workflow_run_'||key,'node_'||key,'task_'||md5(n::text),${asset},${variant},'identity_anchor',${JSON.stringify(profile)}::jsonb,
      0,true,true,'done','updated',now()-interval '10 days'
    FROM (SELECT n,md5(n::text)::uuid::text AS key FROM generate_series(1,${rows}) AS n) samples`
  await client`INSERT INTO story_asset_image_sync_jobs(account_id,run_id,node_id,task_id,asset_id,variant_id,render_key,profile,
    selection_version,is_primary,eligible,status) VALUES(${owner},'ready-run','ready-node','ready-task',${asset},${variant},'identity_anchor',${JSON.stringify(profile)}::jsonb,0,true,true,'ready')`
  await client.unsafe('VACUUM ANALYZE story_asset_image_sync_jobs')
  const [size] = await client`SELECT pg_table_size('story_asset_image_sync_jobs')::bigint AS table_bytes,
    pg_indexes_size('story_asset_image_sync_jobs')::bigint AS index_bytes,
    pg_total_relation_size('story_asset_image_sync_jobs')::bigint AS total_bytes`
  const plans = await client.unsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
    SELECT id FROM story_asset_image_sync_jobs WHERE status IN ('ready','retry') AND available_at <= now()
    ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`)
  const plan = plans[0]!['QUERY PLAN'][0]
  if (!JSON.stringify(plan).includes('story_asset_image_sync_jobs_ready_idx')) throw new Error('Ready work did not use the partial queue index')
  let recoverySql = ''
  const store = new StoryAssetImageSyncStore(drizzle({ client, logger: { logQuery(query) {
    if (query.includes('WITH candidates AS')) recoverySql = query
  } } }) as MinaDbClient)
  await store.promoteCompletedTasks()
  if (!recoverySql) throw new Error('Recovery query was not captured')
  const recoveryPlans = await client.unsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${recoverySql}`)
  const emptyRecoveryPlan = recoveryPlans[0]!['QUERY PLAN'][0]
  if (!JSON.stringify(emptyRecoveryPlan).includes('story_asset_image_sync_jobs_task_idx')) throw new Error('Recovery scanned terminal history instead of the active-work index')
  const cleanupMs: number[] = []
  let deleted = 0
  for (let index = 0; index < 5; index++) {
    const start = performance.now()
    const count = await store.cleanup(new Date(Date.now() - 7 * 86_400_000))
    cleanupMs.push(Math.round((performance.now() - start) * 100) / 100)
    if (count !== 500) throw new Error('Cleanup batch was not bounded to 500 expired jobs')
    deleted += count
  }
  if ((await client`SELECT count(*)::int AS count FROM story_asset_image_sync_jobs WHERE status='ready'`)[0]!.count !== 1) throw new Error('Cleanup removed active work')
  const evidence = { sample: '100,000 terminal jobs and one ready job, with a Chinese description profile', rows: rows + 1,
    profileJsonBytes: Buffer.byteLength(JSON.stringify(profile)), tableBytes: Number(size!.table_bytes), indexBytes: Number(size!.index_bytes),
    totalBytes: Number(size!.total_bytes), bytesPerJob: Math.round(Number(size!.total_bytes) / (rows + 1)),
    readyClaimPlan: plan, emptyRecoveryPlan, cleanupBatchLimit: 500, cleanupMs, deleted,
    noMediaOrHistoryDeletion: true, realAiCalls: 0, canaryConnections: 0,
    limitation: 'Synthetic storage and query-plan probe on disposable PostgreSQL. Excludes normal generation, WAL, backups, replica load and sustained concurrent traffic. Relation sizes reflect initial insertion and indexes, not long-term update bloat. This is not a production capacity benchmark.' }
  await Bun.write('docs/performance/evidence/story-asset-image-sync.json', `${JSON.stringify(evidence, null, 2)}\n`)
  console.log(JSON.stringify(evidence))
} finally {
  await client.end()
  await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
  await admin.end()
}
