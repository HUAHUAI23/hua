/** Administrator-only operations: user moderation, billing, storage, platform tasks. */
import {
  CreateAdminUserSchema,
  AdjustAdminUserCreditsSchema,
  AdminCreditAdjustmentResponseSchema,
  AdminStorageObjectActionSchema,
  AdminStorageObjectListQuerySchema,
  AdminStorageObjectListResponseSchema,
  AdminTaskAggregateQuerySchema,
  AdminTaskAggregateResponseSchema,
  AdminTaskDetailResponseSchema,
  AdminTaskListQuerySchema,
  AdminTaskListResponseSchema,
  AdminTaskParamsSchema,
  AdminTaskResourceParamsSchema,
  AdminUserBillingOverviewResponseSchema,
  AdminUserBillingParamsSchema,
  AdminUserBillingTransactionParamsSchema,
  AdminUserDetailResponseSchema,
  AdminUserListQuerySchema,
  AdminUserListResponseSchema,
  AdminUserResponseSchema,
  AdminImpersonationGrantListResponseSchema,
  AdminImpersonationGrantParamsSchema,
  AdminImpersonationLinkResponseSchema,
  AdminUserStorageOverviewResponseSchema,
  BlockAdminUserSchema,
  CreateAdminImpersonationLinkSchema,
  PlatformPackListResponseSchema,
  PlatformPackParamsSchema,
  PlatformPackResponseSchema,
  PromotePlatformPackSchema,
  UnblockAdminUserSchema,
  UpdateAdminUserRiskSchema,
  UpdateAdminUserAiProcessSchema,
  UpdateAdminUserRoleSchema,
  UpdateAdminUserStatusSchema,
  UpdateAdminUserStorageQuotaSchema,
} from '@mina/contracts/modules/admin'
import {
  StartStorageCleanupSchema,
  StorageCleanupPreviewResponseSchema,
  StorageCleanupRunListQuerySchema,
  StorageCleanupRunListResponseSchema,
  StorageCleanupRunResponseSchema,
  StorageMutationResponseSchema,
  StorageOrphanScanResponseSchema,
  StorageOrphanScanSchema,
  StorageRetentionPolicyResponseSchema,
  UpdateStorageRetentionPolicySchema,
  RuntimeRetentionResponseSchema,
  RuntimeRetentionPreviewResponseSchema,
  RuntimeRetentionRunsResponseSchema,
  UpdateRuntimeRetentionPolicySchema,
} from '@mina/contracts/modules/storage'
import {
  BillingTransactionDetailResponseSchema,
  BillingTransactionListResponseSchema,
  BillingTransactionsQuerySchema,
  BillingTrendQuerySchema,
  BillingTrendResponseSchema,
} from '@mina/contracts/modules/billing'
import { Hono } from 'hono'
import { getRequestLocale } from '@mina/i18n/server'

import {
  PRIVATE_CONTENT_CACHE_CONTROL,
  PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
  setPrivateContentRedirectHeaders,
} from '../../lib/http/private-content-redirect'
import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor, requireBrowserContentAuthActor } from '../accounts/auth-middleware'
import type { AdminImpersonationService } from './admin-impersonation.service'
import type { AdminTasksService } from './admin-tasks.service'
import type { AdminUsersService } from './admin-users.service'
import type { PlatformPacksService } from './platform-packs.service'

export const createAdminRoutes = (
  adminUsersService: AdminUsersService,
  accountsService: AccountsService,
  adminTasksService: AdminTasksService,
  platformPacksService: PlatformPacksService,
  adminImpersonationService: AdminImpersonationService,
): Hono =>
  new Hono()
    .get('/users/:userId/storage/objects/:objectId/content', async (c) => {
      const actor = await requireBrowserContentAuthActor(c, accountsService)
      const url = await adminUsersService.createStorageObjectReadUrl(actor, c.req.param('userId'), c.req.param('objectId'))
      setPrivateContentRedirectHeaders(c)
      return c.redirect(url, 302)
    })
    .post('/users', apiValidator('json', CreateAdminUserSchema), async c => {
      const actor = await requireAuthActor(c, accountsService)
      const user = await accountsService.createUserAsAdmin(actor, c.req.valid('json'))
      const detail = await adminUsersService.getUserDetail(actor, user.id)
      return c.json(AdminUserResponseSchema.parse({ item: detail.user }), 201)
    })
    .get('/users', apiValidator('query', AdminUserListQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        AdminUserListResponseSchema.parse(await adminUsersService.listUsers(actor, c.req.valid('query'))),
      )
    })
    // The per-user sub-resources are declared before `/users/:userId` so their
    // extra segments are matched here rather than swallowed into a user id.
    .get(
      '/users/:userId/billing/overview',
      apiValidator('param', AdminUserBillingParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(AdminUserBillingOverviewResponseSchema.parse({
          item: await adminUsersService.getUserBillingOverview(actor, c.req.valid('param').userId),
        }))
      },
    )
    .get(
      '/users/:userId/billing/trend',
      apiValidator('param', AdminUserBillingParamsSchema),
      apiValidator('query', BillingTrendQuerySchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(BillingTrendResponseSchema.parse(
          await adminUsersService.getUserBillingTrend(
            actor,
            c.req.valid('param').userId,
            c.req.valid('query').range,
          ),
        ))
      },
    )
    .get(
      '/users/:userId/billing/transactions',
      apiValidator('param', AdminUserBillingParamsSchema),
      apiValidator('query', BillingTransactionsQuerySchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(BillingTransactionListResponseSchema.parse(
          await adminUsersService.listUserBillingTransactions(
            actor,
            c.req.valid('param').userId,
            c.req.valid('query'),
          ),
        ))
      },
    )
    .get(
      '/users/:userId/billing/transactions/:transactionId',
      apiValidator('param', AdminUserBillingTransactionParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { transactionId, userId } = c.req.valid('param')
        return c.json(BillingTransactionDetailResponseSchema.parse({
          item: await adminUsersService.getUserBillingTransactionDetail(actor, userId, transactionId),
        }))
      },
    )
    .get(
      '/users/:userId/storage',
      apiValidator('param', AdminUserBillingParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(AdminUserStorageOverviewResponseSchema.parse({
          item: await adminUsersService.getUserStorageOverview(actor, c.req.valid('param').userId),
        }))
      },
    )
    .get(
      '/users/:userId/storage/objects',
      apiValidator('param', AdminUserBillingParamsSchema),
      apiValidator('query', AdminStorageObjectListQuerySchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(AdminStorageObjectListResponseSchema.parse(
          await adminUsersService.listUserStorageObjects(
            actor,
            c.req.valid('param').userId,
            c.req.valid('query'),
          ),
        ))
      },
    )
    .post(
      '/users/:userId/storage/objects/delete',
      apiValidator('param', AdminUserBillingParamsSchema),
      apiValidator('json', AdminStorageObjectActionSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(StorageMutationResponseSchema.parse({
          item: await adminUsersService.deleteUserStorageObjects(
            actor,
            c.req.valid('param').userId,
            c.req.valid('json'),
          ),
        }))
      },
    )
    .post(
      '/users/:userId/storage/objects/restore',
      apiValidator('param', AdminUserBillingParamsSchema),
      apiValidator('json', AdminStorageObjectActionSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(StorageMutationResponseSchema.parse({
          item: await adminUsersService.restoreUserStorageObjects(
            actor,
            c.req.valid('param').userId,
            c.req.valid('json'),
          ),
        }))
      },
    )
    .post(
      '/users/:userId/storage/objects/expire',
      apiValidator('param', AdminUserBillingParamsSchema),
      apiValidator('json', AdminStorageObjectActionSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(StorageMutationResponseSchema.parse({
          item: await adminUsersService.expireUserStorageObjects(
            actor,
            c.req.valid('param').userId,
            c.req.valid('json'),
          ),
        }))
      },
    )
    .post(
      '/users/:userId/storage/orphans',
      apiValidator('param', AdminUserBillingParamsSchema),
      apiValidator('json', StorageOrphanScanSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(StorageOrphanScanResponseSchema.parse({
          item: await adminUsersService.scanUserStorageOrphans(
            actor,
            c.req.valid('param').userId,
            c.req.valid('json'),
          ),
        }))
      },
    )
    .patch(
      '/users/:userId/storage/quota',
      apiValidator('param', AdminUserBillingParamsSchema),
      apiValidator('json', UpdateAdminUserStorageQuotaSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(AdminUserStorageOverviewResponseSchema.parse({
          item: await adminUsersService.updateUserStorageQuota(
            actor,
            c.req.valid('param').userId,
            c.req.valid('json'),
          ),
        }))
      },
    )
    // Platform-wide storage retention. Declared before `/users/:userId` so
    // `storage` is matched as a literal segment rather than read as a user id.
    .get('/storage/runtime/policy', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(RuntimeRetentionResponseSchema.parse({ item: await adminUsersService.getRuntimeRetention(actor) }))
    })
    .put('/storage/runtime/policy', apiValidator('json', UpdateRuntimeRetentionPolicySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(RuntimeRetentionResponseSchema.parse({ item: await adminUsersService.updateRuntimeRetention(actor, c.req.valid('json')) }))
    })
    .get('/storage/runtime/preview', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(RuntimeRetentionPreviewResponseSchema.parse({ item: await adminUsersService.previewRuntimeRetention(actor) }))
    })
    .get('/storage/runtime/runs', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(RuntimeRetentionRunsResponseSchema.parse(await adminUsersService.listRuntimeRetentionRuns(actor)))
    })
    .get('/storage/policy', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(StorageRetentionPolicyResponseSchema.parse({
        item: await adminUsersService.getStoragePolicy(actor),
      }))
    })
    .put('/storage/policy', apiValidator('json', UpdateStorageRetentionPolicySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(StorageRetentionPolicyResponseSchema.parse({
        item: await adminUsersService.updateStoragePolicy(actor, c.req.valid('json')),
      }))
    })
    .get('/storage/cleanup/preview', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const userId = c.req.query('userId')
      return c.json(StorageCleanupPreviewResponseSchema.parse({
        item: await adminUsersService.previewStorageCleanup(actor, userId || undefined),
      }))
    })
    .get('/storage/cleanup/runs', apiValidator('query', StorageCleanupRunListQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(StorageCleanupRunListResponseSchema.parse(
        await adminUsersService.listStorageCleanupRuns(actor, c.req.valid('query')),
      ))
    })
    .post('/storage/cleanup/runs', apiValidator('json', StartStorageCleanupSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(StorageCleanupRunResponseSchema.parse({
        item: await adminUsersService.startStorageCleanup(actor, c.req.valid('json')),
      }), 201)
    })
    .get('/users/:userId', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        AdminUserDetailResponseSchema.parse({
          item: await adminUsersService.getUserDetail(actor, c.req.param('userId')),
        }),
      )
    })
    .patch('/users/:userId/status', apiValidator('json', UpdateAdminUserStatusSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        AdminUserResponseSchema.parse({
          item: await adminUsersService.updateStatus(actor, c.req.param('userId'), c.req.valid('json')),
        }),
      )
    })
    // Support sign-in links. Declared before `/users/:userId` for the same
    // reason as the other sub-resources: the extra segment is matched here.
    .post(
      '/users/:userId/impersonation',
      apiValidator('json', CreateAdminImpersonationLinkSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(
          AdminImpersonationLinkResponseSchema.parse({
            item: await adminImpersonationService.createLink(
              actor,
              c.req.param('userId'),
              c.req.valid('json'),
            ),
          }),
          201,
        )
      },
    )
    .get('/users/:userId/impersonation', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AdminImpersonationGrantListResponseSchema.parse({
        items: await adminImpersonationService.listActiveLinks(actor, c.req.param('userId')),
      }))
    })
    .delete(
      '/users/:userId/impersonation/:grantId',
      apiValidator('param', AdminImpersonationGrantParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { grantId, userId } = c.req.valid('param')
        await adminImpersonationService.revokeLink(actor, userId, grantId)
        return c.json({ revoked: true })
      },
    )
    // The blacklist is its own pair of verbs rather than a status value: a ban
    // carries a duration, a reason and an author, and lifting one has to clear
    // all three rather than just move the status back.
    .post('/users/:userId/block', apiValidator('json', BlockAdminUserSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        AdminUserResponseSchema.parse({
          item: await adminUsersService.blockUser(actor, c.req.param('userId'), c.req.valid('json')),
        }),
      )
    })
    .delete('/users/:userId/block', apiValidator('json', UnblockAdminUserSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        AdminUserResponseSchema.parse({
          item: await adminUsersService.unblockUser(actor, c.req.param('userId'), c.req.valid('json')),
        }),
      )
    })
    .patch('/users/:userId/risk', apiValidator('json', UpdateAdminUserRiskSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        AdminUserResponseSchema.parse({
          item: await adminUsersService.updateRisk(actor, c.req.param('userId'), c.req.valid('json')),
        }),
      )
    })
    .patch('/users/:userId/role', apiValidator('json', UpdateAdminUserRoleSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        AdminUserResponseSchema.parse({
          item: await adminUsersService.updateRole(actor, c.req.param('userId'), c.req.valid('json')),
        }),
      )
    })
    .patch('/users/:userId/ai-process', apiValidator('json', UpdateAdminUserAiProcessSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        AdminUserResponseSchema.parse({
          item: await adminUsersService.updateAiProcessVisibility(actor, c.req.param('userId'), c.req.valid('json')),
        }),
      )
    })
    .post('/users/:userId/credits', apiValidator('json', AdjustAdminUserCreditsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(
        AdminCreditAdjustmentResponseSchema.parse(
          await adminUsersService.adjustCredits(actor, c.req.param('userId'), c.req.valid('json')),
        ),
      )
    })
    // The aggregation shares the list's filter, so the facet counts and the
    // totals always describe the page the operator is looking at.
    .get('/tasks/aggregate', apiValidator('query', AdminTaskAggregateQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AdminTaskAggregateResponseSchema.parse({
        item: await adminTasksService.aggregateTasks(actor, c.req.valid('query')),
      }))
    })
    .get('/tasks', apiValidator('query', AdminTaskListQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AdminTaskListResponseSchema.parse(
        await adminTasksService.listTasks(actor, c.req.valid('query'), getRequestLocale(c)),
      ))
    })
    // Declared before `/tasks/:taskId` so the media path is not read as a task id.
    .get(
      '/tasks/:taskId/resources/:resourceId/content',
      apiValidator('param', AdminTaskResourceParamsSchema),
      async (c) => {
        // Cookie authentication too: this URL is loaded by an <img> or <video>
        // in the console, which cannot carry a bearer header.
        const actor = await requireBrowserContentAuthActor(c, accountsService)
        const { resourceId, taskId } = c.req.valid('param')
        setPrivateContentRedirectHeaders(c)
        return c.redirect(
          await adminTasksService.createResourceReadUrl(actor, {
            expiresInSeconds: PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
            resourceId,
            responseCacheControl: PRIVATE_CONTENT_CACHE_CONTROL,
            taskId,
          }),
          302,
        )
      },
    )
    .get('/tasks/:taskId', apiValidator('param', AdminTaskParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AdminTaskDetailResponseSchema.parse({
        item: await adminTasksService.getTaskDetail(
          actor,
          c.req.valid('param').taskId,
          getRequestLocale(c),
        ),
      }))
    })
    .get('/packs', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(PlatformPackListResponseSchema.parse({ items: await platformPacksService.list(actor) }))
    })
    .post(
      '/packs/:kind/promote',
      apiValidator('param', PlatformPackParamsSchema),
      apiValidator('json', PromotePlatformPackSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(PlatformPackResponseSchema.parse({
          item: await platformPacksService.promote(
            actor,
            c.req.valid('param').kind,
            c.req.valid('json').sourcePackageId,
          ),
        }))
      },
    )
    .post('/packs/:kind/reset', apiValidator('param', PlatformPackParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(PlatformPackResponseSchema.parse({
        item: await platformPacksService.reset(actor, c.req.valid('param').kind),
      }))
    })
