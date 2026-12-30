import { Context } from '@deepseek-ai/cordis'
import { ConnectionSelector, type ConnectionRecord } from '@hua/connections'
import { GenerationError, HuaGenerationService } from '@hua/generation'
import { Config, MEDIA_MIGRATIONS } from '@hua/media-store'
import { volcengineSeedance20Spec } from '@hua/generation-volcengine-ark'
import { VolcengineArkSeedanceCaller, type HttpTransport } from '@hua/provider-callers'
import { Store } from '../../../media/media-store/src/store.ts'
import { binding, reopen } from './fixture.ts'

export const model = volcengineSeedance20Spec.key

export function videoHost(path: string, home: string, endpoint: string) {
  const db = reopen(path, home)
  db.registerMigrations('media', MEDIA_MIGRATIONS)
  db.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
  db.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
  const store = new Store(db, home, Config({}), {
    async probe() {
      return { format: { format_name: 'mp4', duration: '5' }, streams: [{ codec_type: 'video', width: 1280, height: 720 }] }
    },
  })
  const generation = new HuaGenerationService()
  generation.models.register(volcengineSeedance20Spec)
  const caller = new VolcengineArkSeedanceCaller(model, {
    GenerationError, resolveMedia: () => 'https://media.invalid/input.mp4',
  })
  generation.registerCaller(caller.format, model, caller)
  const selector = new ConnectionSelector()
  selector.register({ ...binding, kind: 'video', models: [model], format: caller.format, baseUrl: 'https://ark.invalid' })
  const transport: HttpTransport = {
    request(input, init) {
      const url = new URL(input instanceof Request ? input.url : input)
      return fetch(endpoint + url.pathname, init)
    },
  }
  const ctx = new Context()
  ctx.provide('huaDb', db)
  ctx.provide('mediaStore', store)
  ctx.provide('jobs', {})
  ctx.provide('connections', { selector, select: selector.select.bind(selector), list: selector.list.bind(selector) })
  ctx.provide('generation', generation)
  ctx.provide('generationRouteResolver', {
    resolve: (connection: ConnectionRecord, taskId: string, submissionToken: string, signal: AbortSignal) => ({
      taskId, submissionToken, signal, transport, format: caller.format, baseUrl: connection.baseUrl,
      source: connection.source, connectionId: connection.id,
    }),
  })
  return { ctx, db, store }
}
