/** Cloud generation Host shared by the download tests and the child process that crashes. */
import { createFakeCloudAccess, type CloudOperation } from '@hua/account'
import { FakeConnectionsService } from '@hua/connections'
import type { HuaDatabase } from '@hua/db'
import { HuaGenerationService } from '@hua/generation'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { createFakeCloudGenerationRouteResolver } from '@hua/generation-route'
import { Config as MediaConfig, MEDIA_MIGRATIONS } from '@hua/media-store'
import { Store } from '../../../media/media-store/src/store.ts'
import { CloudGatewayMediaCaller } from '../../generation-cloud/src/index.ts'
import { GenTasksService, type GenTaskDependencies } from '../src/index.ts'
import { GEN_TASK_MIGRATIONS } from '../src/schema.ts'
import { connectionId, origin } from './fixture.ts'

const gatewayBaseUrl = 'https://gw.hua.example.test'
export const downloadOrigin = 'https://download.hua.example.test'
export const identity = { userId: 'user', accountId: 'original', environment: 'https://api.example.test' }
export const input = {
  origin, source: 'cloud' as const, idempotencyKey: 'create', draft: { model: openAIImageSpec.key, params: { prompt: 'sky' } },
}

export function cloudHost(
  database: HuaDatabase, home: string, respond: (operation: CloudOperation, signal: AbortSignal) => Promise<Response>,
  trustedUploadOrigins: readonly string[] = [downloadOrigin],
) {
  database.registerMigrations('media', MEDIA_MIGRATIONS)
  database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
  database.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
  database.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)
  const store = new Store(database, home, MediaConfig({}))
  store.registerOwnerKind('task', 'local')
  const account = createFakeCloudAccess(respond)
  account.bind(identity)
  const connections = new FakeConnectionsService()
  connections.registerCloudConnection({ id: connectionId, kind: 'image', gatewayBaseUrl, models: [openAIImageSpec.key] })
  const routes = createFakeCloudGenerationRouteResolver({
    connections, account, trustedGatewayOrigin: gatewayBaseUrl, trustedUploadOrigins,
  })
  const caller = new CloudGatewayMediaCaller()
  const generation = new HuaGenerationService()
  let removeModel = generation.models.register(openAIImageSpec)
  const vendor = (tasks: GenTasksService, available: boolean) => {
    if (available) removeModel = generation.models.register(openAIImageSpec)
    else removeModel()
    tasks.vendorChanged({ keys: [openAIImageSpec.key], available })
  }
  generation.registerCaller(caller.format, caller.key, caller)
  const open = (overrides: Partial<GenTaskDependencies> = {}) => new GenTasksService({
    database, mediaStore: store, config: { pollBackoffMs: [5] },
    validate: draft => generation.validate(draft), estimate: task => generation.estimate(task),
    modelKind: key => generation.listModels().find(model => model.key === key)?.kind,
    quoteCloud: () => Promise.reject(new Error('Unexpected quote')),
    submit: (task, route) => generation.submit(task, route),
    resolveCaller: (format, model) => generation.callers.resolve(format, model),
    currentCloudBinding: () => account.current(),
    selectConnection: choice => connections.select(choice), listConnections: kind => connections.list(kind),
    reportConnectionSuccess: () => {}, reportConnectionFailure: () => {}, releaseConnection: () => {},
    resolveRoute: (...args) => routes.resolve(...args),
    startJob: () => { throw new Error('Unexpected job') },
    ...overrides,
  })
  return { store, account, open, vendor }
}
