/** CHN 本机运行记录。提示词覆盖与风格档案由各自插件登记备份。 */
import type { Context } from '@deepseek-ai/cordis'
import type { ModuleMigration } from '@hua/db'
import { ChainsController } from './controller.ts'
import { localChains } from './local.ts'
import { chainDefinitions } from './registry.ts'
import { ChainJobs } from './jobs.ts'
import { createChains } from './provider.ts'
import { routesSchema } from './spend.ts'
import { ChainStore, readChainReservations, recoverChainUsage } from './store.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host 应用与恢复共用的本机存储，首次提交回执后发通知。 */
    chainStore: ChainStore
  }
}

const hex = '[0-9a-f]'
const uuid = `${hex.repeat(8)}-${hex.repeat(4)}-7${hex.repeat(3)}-[89ab]${hex.repeat(3)}-${hex.repeat(12)}`
const id = `id TEXT PRIMARY KEY NOT NULL CHECK (id GLOB '${uuid}')`
const timestamps = 'created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL'
const status = "status TEXT NOT NULL CHECK (status IN ('ready', 'blocked'))"

/** 运行与终态分列，计划图只存逐镜数据。 */
export const CHAIN_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(db) {
    db.exec(`
      CREATE TABLE chain_runs (
        ${id}, ${timestamps},
        scope_kind TEXT NOT NULL CHECK (scope_kind IN ('canvas', 'project')),
        scope_id TEXT NOT NULL CHECK (scope_id GLOB '${uuid}'),
        chain_key TEXT NOT NULL CHECK (chain_key IN (
          'screenplay', 'style', 'assets_extract', 'storyboard', 'shots_compile', 'review', 'watch')),
        idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) > 0),
        request_hash TEXT NOT NULL CHECK (length(request_hash) = 64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
        session_id TEXT NOT NULL,
        job_id TEXT,
        input_json TEXT NOT NULL CHECK (json_valid(input_json) AND json_type(input_json) = 'object'),
        state TEXT NOT NULL CHECK (state IN ('running', 'succeeded', 'failed', 'interrupted', 'unknown', 'cancelled')),
        seq INTEGER NOT NULL CHECK (seq > 0),
        total INTEGER NOT NULL CHECK (total > 0),
        completed INTEGER NOT NULL CHECK (completed BETWEEN 0 AND total),
        usage_json TEXT NOT NULL CHECK (json_valid(usage_json) AND json_type(usage_json) = 'object'),
        outcome_json TEXT CHECK (outcome_json IS NULL OR (json_valid(outcome_json) AND json_type(outcome_json) = 'object')),
        error_code TEXT,
        CHECK ((state = 'running') = (outcome_json IS NULL)),
        CHECK ((state IN ('failed', 'interrupted', 'unknown')) = (error_code IS NOT NULL)),
        UNIQUE (scope_kind, scope_id, idempotency_key)
      ) STRICT;
      CREATE INDEX chain_runs_state ON chain_runs(state, updated_at);
      CREATE TABLE plans (
        ${id}, ${timestamps},
        run_id TEXT NOT NULL UNIQUE REFERENCES chain_runs(id),
        canvas_id TEXT NOT NULL CHECK (canvas_id GLOB '${uuid}'),
        compiler_version TEXT NOT NULL,
        ${status}
      ) STRICT;
      CREATE INDEX plans_canvas ON plans(canvas_id, created_at);
      CREATE TABLE plan_items (
        ${id}, ${timestamps},
        plan_id TEXT NOT NULL REFERENCES plans(id),
        ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
        identity_key TEXT NOT NULL,
        fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^a-f0-9]*'),
        ${status},
        graph_json TEXT NOT NULL CHECK (json_valid(graph_json) AND json_type(graph_json) = 'object'),
        report_json TEXT NOT NULL CHECK (json_valid(report_json) AND json_type(report_json) = 'object'),
        UNIQUE (plan_id, ordinal),
        UNIQUE (plan_id, identity_key)
      ) STRICT;
      CREATE TABLE chain_applications (
        ${id}, ${timestamps},
        run_id TEXT NOT NULL REFERENCES chain_runs(id),
        item_key TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'applied')),
        target_json TEXT NOT NULL CHECK (json_valid(target_json) AND json_type(target_json) = 'object'),
        receipt_json TEXT CHECK (receipt_json IS NULL OR (json_valid(receipt_json) AND json_type(receipt_json) = 'object')),
        CHECK ((state = 'applied') = (receipt_json IS NOT NULL)),
        UNIQUE (run_id, item_key)
      ) STRICT;
    `)
  },
}, {
  version: 2,
  up(db) {
    db.exec(`
      ALTER TABLE chain_runs ADD COLUMN stage TEXT NOT NULL DEFAULT 'queued'
        CHECK (stage IN ('queued', 'running', 'repair'));
      ALTER TABLE chain_runs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0);
      UPDATE chain_runs SET stage='running', attempt=1 WHERE job_id IS NOT NULL OR completed>0;
    `)
  },
}, {
  version: 3,
  up(db) {
    db.exec(`
      ALTER TABLE chain_runs ADD COLUMN reserved_amount REAL CHECK(reserved_amount >= 0);
      CREATE INDEX chain_runs_budget ON chain_runs(session_id, state) WHERE reserved_amount IS NOT NULL;
    `)
  },
}]

/** Host 通过 Cordis 管理迁移登记的生命周期。 */
export const name = 'hua-chains'
/** 本地存储依赖。 */
export const inject = ['huaDb']

/** @param ctx - 已安装 huaDb 的 Host 上下文。 */
export function apply(ctx: Context, config: object = {}): void {
  const spendConfig = routesSchema.parse(config)
  const { routes } = spendConfig
  ctx.effect(() => ctx.huaDb.registerMigrations('chains', CHAIN_MIGRATIONS), 'chain migrations')
  ctx.provide('promptProtocols', (chain, locale) => {
    const definition = chainDefinitions.find(item => item.promptKey === chain)
    return definition && localChains.resolve(definition.key, locale).protocols
  })
  ctx.inject(['huaUsage'], scope => {
    scope.effect(() => scope.huaUsage.registerReservations(readChainReservations), 'chain reservations')
  })
  ctx.inject(['chainJobs', 'huaUsage'], scope => {
    try {
      scope.huaDb.transaction(recoverChainUsage)
    } catch (cause) {
      // 整批回滚后仍按运行预留差额，下次启动用相同调用键重试。
      scope.logger(name).warn('链用量补账失败，已保留待结算费用', { cause })
    }
  })
  ctx.provide('chainStore', new ChainStore(ctx.huaDb, event => { ctx.emit('hua/chains/applied', event) }))
  const dependencies = ['canvas', 'chainJobs', 'documents', 'storyAssets', 'styleProfiles', 'generation']
  if (routes.length) dependencies.push('llm', 'sessions', 'connections', 'promptPacks', 'huaUsage')
  if (routes.some(route => route.vision)) dependencies.push('mediaStore', 'mediaDerive', 'attachments')
  ctx.inject(dependencies, scope => {
    const { chains, chainPreview, chainSpend, playbookChains } = createChains(scope, spendConfig)
    scope.provide('chains', chains)
    scope.provide('chainPreview', chainPreview)
    scope.provide('chainSpend', chainSpend)
    scope.provide('playbookChains', playbookChains)
  })
  ctx.inject(['canvas', 'chains'], scope => { new ChainsController(scope) })
  ctx.inject(['jobs'], scope => {
    const jobs = new ChainJobs(scope)
    scope.effect(() => () => { jobs.dispose() }, 'chain jobs')
    scope.provide('chainJobs', jobs)
  })
}
