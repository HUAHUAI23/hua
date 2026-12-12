import { BackgroundTaskScheduler } from './app/background-scheduler'
import { installShutdownSignals, ServerLifecycle } from './app/server-lifecycle'
import { createApp } from './app/create-app'
import { createAppDependencies } from './app/dependencies'
import { apiEnv } from './config/env'
import { instrumentOutboundFetch, startTrafficSummaryLog } from './lib/http/traffic-meter'
import { appLogger } from './lib/logger/logger'

/**
 * Drain the old generation before --hot creates new services, buses and pools.
 * Stopping only cron leaves old chat workers and collaboration rooms alive.
 */
const hotReloadState = globalThis as typeof globalThis & {
  __minaBackgroundScheduler?: { stop(): void }
  __minaServerRuntime?: { lifecycle: ServerLifecycle; disposeSignals(): void }
  __minaTrafficMetering?: () => void
}
hotReloadState.__minaBackgroundScheduler?.stop()
if (hotReloadState.__minaServerRuntime) {
  const previous = hotReloadState.__minaServerRuntime
  const result = await previous.lifecycle.shutdown()
  previous.disposeSignals()
  if (!result.drained || result.errors.length) throw new Error('Previous API generation did not drain; restart the development process.')
}

const dependencies = createAppDependencies()
const app = createApp(dependencies)
// Recover the durable manual-review queue even when periodic task polling is disabled in development.
const scheduler = new BackgroundTaskScheduler({
  billingService: dependencies.billingService,
  knowledgeTasks: { async reconcile() { await dependencies.knowledgeCalls?.recoverExpired(); await dependencies.knowledgeWorker?.tick() } },
  adminUsersService: dependencies.adminUsersService,
  chatService: dependencies.chatService,
  studioOperationsService: dependencies.studioOperationsService,
  cronPattern: apiEnv.schedulerCron,
  logger: appLogger,
  mediaObjectService: dependencies.mediaObjectService,
  screenwritingService: dependencies.screenwritingServices.stages,
  storageLifecycleService: dependencies.storageLifecycleService,
  tasksService: dependencies.tasksService,
  workflowsService: dependencies.workflowsService,
  ...(dependencies.mediaReview ? { mediaReviewEngine: dependencies.mediaReview.engine } : {}),
  ...(dependencies.payments ? { payments: dependencies.payments.service } : {}),
  ...(dependencies.market ? { market: dependencies.market.maintenance } : {}),
  ...(dependencies.freeChat ? { freeChat: dependencies.freeChat.maintenance } : {}),
  ...(dependencies.productHelp ? { productHelp: dependencies.productHelp.maintenance } : {}),
  ...(dependencies.agents ? { agents: dependencies.agents.maintenance } : {}),
  ...(dependencies.mediaCompositions ? { mediaCompositions: dependencies.mediaCompositions } : {}),
  ...(dependencies.mediaPreviews ? { mediaPreviews: dependencies.mediaPreviews } : {}),
})

const lifecycle = new ServerLifecycle({
  stopAccepting() {
    scheduler.stop()
    dependencies.storyAssetImageSyncService?.stop()
    dependencies.runtimeTuningService.stop()
    dependencies.routing?.stop()
    dependencies.growth?.settings.stop()
    dependencies.market?.settings.stop()
    dependencies.creditTopUp?.settings.stop()
    dependencies.knowledgeWorker?.stop()
    dependencies.tasksService.stopAccepting()
    dependencies.chatService.stop()
    dependencies.studioOperationsService.stop()
    dependencies.screenwritingServices.cast?.stop()
  },
  async drain() {
    const results = await Promise.allSettled([
      scheduler.drain(apiEnv.shutdownGraceSeconds * 1000 + 5000).then(drained => {
        if (!drained) throw new Error('Scheduler did not drain.')
      }),
      dependencies.studioOperationsService.drain(),
      dependencies.storyAssetImageSyncService?.drain(),
      dependencies.knowledgeWorker?.drain(apiEnv.shutdownGraceSeconds * 1000 + 4000).then(drained => { if (!drained) throw new Error('Knowledge worker did not drain.') }),
      dependencies.tasksService.drain(),
      dependencies.chatService.drain(),
      dependencies.screenwritingServices.cast?.drain(),
    ])
    const errors = results.filter(result => result.status === 'rejected').map(result => result.reason)
    if (errors.length) throw new AggregateError(errors, 'Background work did not drain.')
  },
  abort() {
    dependencies.tasksService.stop()
    dependencies.knowledgeWorker?.abort()
    dependencies.chatService.abort()
    dependencies.abortScriptCalls?.()
  },
  closeRooms: () => dependencies.workflowYjsRoomService.close(),
  closeDatabase: async seconds => { await dependencies.closeDatabase?.(seconds) },
  report: (error, phase) => appLogger.error({ error, phase }, 'Server lifecycle operation failed.'),
}, { graceMs: apiEnv.shutdownGraceSeconds * 1000, abortMs: 5000, databaseTimeoutSeconds: 5 })

const disposeSignals = installShutdownSignals(lifecycle, code => {
  appLogger.info({ exitCode: code }, 'API server shutdown finished.')
  process.exit(code)
})
hotReloadState.__minaServerRuntime = { lifecycle, disposeSignals }

// Administrator-tuned limits: loaded now and refreshed periodically on every replica.
dependencies.runtimeTuningService.start()
dependencies.routing?.start()
dependencies.growth?.settings.start()
dependencies.market?.settings.start()
dependencies.creditTopUp?.settings.start()

// Egress ledger: response, realtime and outbound sizes summarized every ten minutes.
hotReloadState.__minaTrafficMetering?.()
if (apiEnv.nodeEnv !== 'test') {
  const stopSummary = startTrafficSummaryLog()
  const restoreFetch = instrumentOutboundFetch()
  hotReloadState.__minaTrafficMetering = () => { stopSummary(); restoreFetch() }
}

// Durable imports recover even when the general cron scheduler is disabled.
if (apiEnv.nodeEnv !== 'test') {
  dependencies.knowledgeWorker?.start()
  dependencies.storyAssetImageSyncService?.start()
}

if (apiEnv.schedulerEnabled && apiEnv.nodeEnv !== 'test') {
  scheduler.start()
  hotReloadState.__minaBackgroundScheduler = scheduler
}

export { app, scheduler, lifecycle }
export type { AppType } from './client'

export const apiServer = {
  port: apiEnv.port,
  fetch: (request: Request, server: Parameters<typeof app.fetch>[1]) => lifecycle.handle(request, () => app.fetch(request, server)),
  websocket: lifecycle.websocket,
}

// Explicit ownership gives shutdown a server handle even before the first request.
// Docker imports the configuration and registers its combined web/API server below.
if (import.meta.main) {
  lifecycle.attachServer(Bun.serve(apiServer))
  if (apiEnv.nodeEnv !== 'test') appLogger.info({ port: apiEnv.port }, 'API server started.')
}
