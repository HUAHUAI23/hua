import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import { Hono } from 'hono'
import postgres from 'postgres'

import type { MarketKind } from '@mina/contracts/modules/market'
import { normalizePostgresUrl } from '../../db/database-url'
import type { MinaDbClient } from '../../db/client'
import { HttpError } from '../../lib/http/http-error'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeMarketListingArchive } from '../../db/upgrade-market-listing-archive'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import { DrizzlePromptModulesRepository } from '../agent/repositories/drizzle-prompt-modules.repository'
import { mutateBalanceInTransaction } from '../billing/billing.drizzle-repository'
import { StudioPackSource, createMarketModule, type MarketModule } from '../../app/market-composition'
import { createMarketRoutes } from './market.routes'
import { createAdminMarketRoutes } from './admin-market.routes'
import { createMarketSettings } from './market-settings'
import { MarketRepository } from './market.repository'
import type { MarketPackSource, MarketTrialSessions } from './ports'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const admin: AuthActor = { userId: 'u_admin', accountId: 'a_admin', role: 'admin' }
const seller: AuthActor = { userId: 'u_seller', accountId: 'a_seller', role: 'user' }
const buyer: AuthActor = { userId: 'u_buyer', accountId: 'a_buyer', role: 'user' }
const rich: AuthActor = { userId: 'u_rich', accountId: 'a_rich', role: 'user' }
const stranger: AuthActor = { userId: 'u_stranger', accountId: 'a_stranger', role: 'user' }
const operator: AuthActor = { userId: 'u_operator', accountId: 'a_operator', role: 'operator' }
const actors = [admin, seller, buyer, rich, stranger, operator]

const TABLES = [
  'users', 'accounts', 'billing_holds', 'billing_transactions', 'system_settings', 'auth_events', 'invitations',
  'agent_prompt_packages', 'agent_prompt_modules',
  'market_tags', 'market_contents', 'market_listings', 'market_listing_versions', 'market_purchases', 'market_reviews',
  'market_reports', 'market_trial_usage', 'market_listing_daily_stats', 'market_moderation_events',
]

describe.skipIf(!databaseUrl)('creative market with real PostgreSQL', () => {
  const schemaName = `market_test_${crypto.randomUUID().replaceAll('-', '')}`
  let control: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let db: MinaDbClient
  let market: MarketModule
  let packages: DrizzlePromptModulesRepository
  let app: Hono
  let sessionActor: AuthActor = buyer
  const trials: string[] = []
  const discarded: string[] = []

  const balance = async (accountId: string) => Number((await client<{ credit_balance: string }[]>`select credit_balance from accounts where id = ${accountId}`)[0]!.credit_balance)
  const grant = (accountId: string, amount: number) => db.transaction(tx => mutateBalanceInTransaction(tx, {
    id: `btx_${crypto.randomUUID()}`, accountId, amount, currency: 'credit', description: 'test grant', idempotencyKey: `grant:${crypto.randomUUID()}`,
    sourceType: 'admin_adjustment', type: 'admin_adjustment', timestamp: new Date().toISOString(),
  }))

  /** A published listing of the seller's studio package, approved by the administrator. */
  const publishListing = async (input: { price: number; visibility: 'public' | 'hidden'; title?: string; cover?: { cardMediaId: string; heroMediaId: string } }) => {
    const pkg = await packages.createPackageWithModules({
      accountId: seller.accountId, description: 'A screenplay method', id: `prompt_package_${crypto.randomUUID()}`, isActive: false,
      name: input.title ?? 'Tight screenplays', timestamp: new Date().toISOString(),
      modules: [{ chainKey: 'writing.screenplay', locale: 'zh-Hans', items: [{ name: 'Beats', content: `Every scene turns. ${crypto.randomUUID()}`, isEnabled: true }] },
        { chainKey: 'conversation.general', locale: 'zh-Hans', items: [{ name: 'Tone', content: 'Answer briefly.', isEnabled: true }] }],
    })
    const created = await market.routes.seller.create(seller, { kind: 'studio', draft: {
      sourcePackageId: `${pkg.id}@zh-Hans`, title: input.title ?? 'Tight screenplays', summary: 'Scenes that turn', description: '# How',
      cover: input.cover ?? { cardMediaId: 'media_card', heroMediaId: 'media_hero' }, price: input.price, visibility: input.visibility,
      trialScope: { chains: ['conversation.general'] },
    } })
    const submitted = await market.routes.seller.submit(seller, created.id)
    expect(submitted.status).toBe('pending')
    await market.admin.decide(admin, submitted.pendingVersion!.id, { decision: 'approve' })
    return created.id
  }

  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await control.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const url = new URL(normalizePostgresUrl(databaseUrl!))
    url.searchParams.set('search_path', schemaName)
    client = postgres(url.toString(), { max: 12, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, TABLES)
    // Exercise an existing installation and an already-upgraded installation.
    await client`ALTER TABLE market_listings DROP COLUMN seller_archived_at`
    await upgradeMarketListingArchive(client)
    await upgradeMarketListingArchive(client)
    db = drizzle({ client }) as unknown as MinaDbClient
    for (const actor of actors) {
      await client`insert into users (id, email, role) values (${actor.userId}, ${`${actor.userId}@example.test`}, ${actor.role})`
      await client`insert into accounts (id, owner_user_id, name, storage_root_prefix) values (${actor.accountId}, ${actor.userId}, ${actor.userId}, ${actor.accountId})`
    }
    packages = new DrizzlePromptModulesRepository(db)
    const studio = new StudioPackSource(db, packages)
    const sessions: MarketTrialSessions = {
      createScriptTrial: async () => { throw new Error('not used') },
      createStudioTrial: async input => { const id = `thread_${crypto.randomUUID()}`; trials.push(`${input.accountId}:${input.listingId}`); return id },
      removeExpired: async () => 0,
    }
    market = createMarketModule({
      db,
      settings: createMarketSettings(db),
      sources: new Map<MarketKind, MarketPackSource>([['studio', studio]]),
      membership: { isMember: async () => true, membershipRequired: () => false },
      media: { assertCover: async () => {}, readUrl: async (_owner, id) => `https://storage.test/${id}`, discard: async (_owner, id) => { discarded.push(id) } },
      risk: { flags: async () => [] },
      sessions,
    })
    const view = await market.admin.policy(admin)
    await market.admin.savePolicy(admin, { expectedRevision: view.revision, config: { ...view.config, enabled: true, listingEligibility: 'all', trialTurnLimit: 2, settlementDays: 7 } })
    app = new Hono()
      .onError((error, c) => error instanceof HttpError ? c.json({ error: { code: error.code } }, error.status) : c.json({ error: { code: 'INTERNAL', message: error.message } }, 500))
      .route('/market', createMarketRoutes(market.routes, { getActorForSessionToken: async () => sessionActor } as unknown as AccountsService))
      .route('/admin/market', createAdminMarketRoutes(market.admin, { getActorForSessionToken: async () => sessionActor } as unknown as AccountsService))
  }, 60_000)

  afterAll(async () => {
    if (client) await client.end()
    if (control) {
      await control.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await control.end()
    }
  })

  test('a seller lists a package, review publishes it, and a buyer pays the price with the commission split', async () => {
    const listingId = await publishListing({ price: 5, visibility: 'hidden' })
    const detail = await market.routes.catalog.detail(buyer, listingId, 'zh-Hans')
    expect(detail.status).toBe('published')
    expect(detail.firstPublishedAt).not.toBeNull()
    expect(detail.coverage.chains).toContain('writing.screenplay')

    await expect(market.routes.purchases.purchase(buyer, listingId, 5)).rejects.toMatchObject({ code: 'CREDITS_INSUFFICIENT' })
    await grant(buyer.accountId, 10)
    await expect(market.routes.purchases.purchase(buyer, listingId, 4)).rejects.toMatchObject({ code: 'MARKET_PRICE_CHANGED' })
    const purchase = await market.routes.purchases.purchase(buyer, listingId, 5)
    expect(purchase.price).toBe(5)
    expect(purchase.settlementStatus).toBe('pending')
    expect(purchase.shellPackageId).toBeTruthy()
    expect(await balance(buyer.accountId)).toBe(5)
    const [row] = await client<{ commission_amount: string; seller_amount: string }[]>`select commission_amount, seller_amount from market_purchases where id = ${purchase.id}`
    expect(Number(row!.commission_amount)).toBe(1)
    expect(Number(row!.seller_amount)).toBe(4)
    // The seller's income waits for its settlement date.
    expect(await balance(seller.accountId)).toBe(0)

    // Repeating the purchase hands back the same licence and never charges twice.
    const again = await market.routes.purchases.purchase(buyer, listingId, 5)
    expect(again.id).toBe(purchase.id)
    expect(await balance(buyer.accountId)).toBe(5)
    await expect(market.routes.purchases.purchase(seller, listingId, 5)).rejects.toMatchObject({ code: 'MARKET_SELF_PURCHASE' })
  })

  test('concurrent purchases by one buyer create one licence and one debit', async () => {
    const listingId = await publishListing({ price: 3, visibility: 'public', title: 'Concurrent' })
    await grant(rich.accountId, 100)
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => market.routes.purchases.purchase(rich, listingId, 3)))
    expect(results.every(result => result.status === 'fulfilled')).toBe(true)
    const ids = new Set(results.map(result => (result as PromiseFulfilledResult<{ id: string }>).value.id))
    expect(ids.size).toBe(1)
    expect(await balance(rich.accountId)).toBe(97)
    const [count] = await client<{ count: number }[]>`select count(*)::int as count from billing_transactions where account_id = ${rich.accountId} and type = 'market_purchase'`
    expect(count!.count).toBe(1)
  })

  test('hidden prompts are never readable by the buyer; public ones are, and copy into a personal package', async () => {
    const hiddenId = await publishListing({ price: 0, visibility: 'hidden', title: 'Hidden free' })
    const hidden = await market.routes.purchases.purchase(stranger, hiddenId, 0)
    expect(hidden.settlementStatus).toBe('free')
    await expect(market.routes.catalog.content(stranger, hiddenId)).rejects.toMatchObject({ code: 'MARKET_CONTENT_HIDDEN' })
    const resolved = await market.routes.purchases.resolve(stranger.accountId, { listingId: hiddenId, purchaseId: hidden.id, trial: false })
    expect(resolved?.visibility).toBe('hidden')
    expect(resolved?.content.kind).toBe('studio')
    // The seller and administrators read their own listing's prompts.
    expect((await market.routes.catalog.content(seller, hiddenId)).kind).toBe('studio')

    const publicId = await publishListing({ price: 0, visibility: 'public', title: 'Public free' })
    const owned = await market.routes.purchases.purchase(stranger, publicId, 0)
    expect((await market.routes.catalog.content(stranger, publicId)).kind).toBe('studio')
    const fork = await market.routes.purchases.fork(stranger, owned.id, 'My copy')
    const copy = await packages.findPackage({ accountId: stranger.accountId, packageId: fork.packageId })
    expect(copy?.origin?.listingId).toBe(publicId)
    expect(copy?.marketRef).toBeUndefined()
    await expect(market.routes.purchases.fork(stranger, hidden.id, 'Nope')).rejects.toMatchObject({ code: 'MARKET_CONTENT_HIDDEN' })
  })

  test('only licence holders review; editing moves the rating by the difference', async () => {
    const listingId = await publishListing({ price: 0, visibility: 'public', title: 'Reviewed' })
    await expect(market.routes.community.upsertReview(rich, listingId, { rating: 5 })).rejects.toMatchObject({ code: 'MARKET_REVIEW_NOT_ALLOWED' })
    await market.routes.purchases.purchase(rich, listingId, 0)
    await market.routes.community.upsertReview(rich, listingId, { rating: 5, body: 'Great' })
    await market.routes.community.upsertReview(rich, listingId, { rating: 3, body: 'Fine' })
    const [listing] = await client<{ rating_sum: number; rating_count: number }[]>`select rating_sum, rating_count from market_listings where id = ${listingId}`
    expect(listing).toMatchObject({ rating_sum: 3, rating_count: 1 })
    await expect(market.routes.community.upsertReview(seller, listingId, { rating: 5 })).rejects.toMatchObject({ code: 'MARKET_REVIEW_NOT_ALLOWED' })
  })

  test('settlement credits the seller once; a refund after it takes the income back as far as the balance allows', async () => {
    const listingId = await publishListing({ price: 10, visibility: 'hidden', title: 'Settled' })
    await grant(rich.accountId, 10)
    const purchase = await market.routes.purchases.purchase(rich, listingId, 10)
    await client`update market_purchases set settle_at = now() - interval '1 minute' where id = ${purchase.id}`
    const before = await balance(seller.accountId)
    expect(await market.routes.purchases.settleDue()).toBeGreaterThanOrEqual(1)
    expect(await market.routes.purchases.settleDue()).toBe(0)
    expect(await balance(seller.accountId)).toBe(before + 8)

    // The seller spends most of it before a report is upheld: the platform carries the rest.
    await grant(seller.accountId, -(await balance(seller.accountId) - 3))
    const richBefore = await balance(rich.accountId)
    const refunded = await market.admin.refund(admin, purchase.id, { reason: 'Plagiarism upheld', revoke: true })
    expect(refunded.refundAmount).toBe(10)
    expect(refunded.clawbackAmount).toBe(3)
    expect(refunded.platformAbsorbed).toBe(5)
    expect(refunded.status).toBe('revoked')
    expect(await balance(seller.accountId)).toBe(0)
    expect(await balance(rich.accountId)).toBe(richBefore + 10)
    // A revoked licence no longer resolves: runs fall back to the platform default.
    expect(await market.routes.purchases.resolve(rich.accountId, { listingId, purchaseId: purchase.id, trial: false })).toBeUndefined()
  })

  test('a refund inside the settlement window cancels the income instead', async () => {
    const listingId = await publishListing({ price: 4, visibility: 'public', title: 'Window' })
    await grant(rich.accountId, 4)
    const purchase = await market.routes.purchases.purchase(rich, listingId, 4)
    const sellerBefore = await balance(seller.accountId)
    const refunded = await market.admin.refund(admin, purchase.id, { reason: 'Misleading', revoke: false })
    expect(refunded.settlementStatus).toBe('cancelled')
    expect(refunded.clawbackAmount).toBe(0)
    expect(await balance(seller.accountId)).toBe(sellerBefore)
    await client`update market_purchases set settle_at = now() - interval '1 minute' where id = ${purchase.id}`
    await market.routes.purchases.settleDue()
    expect(await balance(seller.accountId)).toBe(sellerBefore)
  })

  test('trials stay inside their scope and their turns', async () => {
    const listingId = await publishListing({ price: 2, visibility: 'hidden', title: 'Trial' })
    const trial = await market.routes.trials.start(stranger, listingId)
    expect(trial.threadId).toBeTruthy()
    await expect(market.routes.trials.takeTurn(stranger.accountId, listingId, { chainKey: 'writing.screenplay' })).rejects.toMatchObject({ code: 'MARKET_TRIAL_OUT_OF_SCOPE' })
    await market.routes.trials.takeTurn(stranger.accountId, listingId, { chainKey: 'conversation.general' })
    await market.routes.trials.takeTurn(stranger.accountId, listingId, { chainKey: 'conversation.general' })
    await expect(market.routes.trials.takeTurn(stranger.accountId, listingId, { chainKey: 'conversation.general' })).rejects.toMatchObject({ code: 'MARKET_TRIAL_EXHAUSTED' })
    // The seller tries without spending turns.
    for (let turn = 0; turn < 3; turn += 1) await market.routes.trials.takeTurn(seller.accountId, listingId, { chainKey: 'conversation.general' })
    const [stats] = await client<{ trials: number }[]>`select coalesce(sum(trial_accounts), 0)::int as trials from market_listing_daily_stats where listing_id = ${listingId}`
    expect(stats!.trials).toBe(1)
  })

  test('a cover nothing shows any more is deleted at once; a live one stays until a newer version replaces it', async () => {
    const run = crypto.randomUUID().slice(0, 8)
    const cover = (name: string) => ({ cardMediaId: `${run}_${name}_card`, heroMediaId: `${run}_${name}_hero` })
    const a = cover('a'), b = cover('b'), c = cover('c'), d = cover('d')
    const ids = (cover: { cardMediaId: string; heroMediaId: string }) => [cover.cardMediaId, cover.heroMediaId]
    const listingId = await publishListing({ price: 2, visibility: 'hidden', title: 'Covers', cover: a })
    discarded.length = 0
    const draft = (await market.routes.seller.detail(seller, listingId)).draft
    // Replacing the live cover in a draft keeps it: buyers still see it.
    await market.routes.seller.saveDraft(seller, listingId, { ...draft, cover: b })
    expect(discarded).toEqual([])
    // Replacing a draft-only cover deletes it.
    await market.routes.seller.saveDraft(seller, listingId, { ...draft, cover: c })
    expect(discarded.toSorted()).toEqual(ids(b).toSorted())
    // Submitting keeps the live cover; approving the new version lets it go.
    const pending = await market.routes.seller.submit(seller, listingId)
    expect(discarded).toHaveLength(2)
    // An operator reviews as an administrator would; a buyer cannot.
    await expect(market.admin.decide(buyer, pending.pendingVersion!.id, { decision: 'approve' })).rejects.toMatchObject({ status: 403 })
    await market.admin.decide(operator, pending.pendingVersion!.id, { decision: 'approve' })
    expect(discarded.toSorted()).toEqual([...ids(b), ...ids(a)].toSorted())
    // A discarded draft takes its cover with it; the live one stays.
    await market.routes.seller.saveDraft(seller, listingId, { ...draft, cover: d })
    await market.routes.seller.discardDraft(seller, listingId)
    expect(discarded.toSorted()).toEqual([...ids(b), ...ids(a), ...ids(d)].toSorted())
  })

  test('rankings come from daily statistics; a removed listing revokes and refunds its licences', async () => {
    const listingId = await publishListing({ price: 1, visibility: 'public', title: 'Removed' })
    await grant(buyer.accountId, 1)
    const purchase = await market.routes.purchases.purchase(buyer, listingId, 1)
    await market.admin.analyticsView(admin, { from: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) })
    await market.maintenance.advance()
    const [ranked] = await client<{ sales_count: number; popularity_30d: number }[]>`select sales_count, popularity_30d from market_listings where id = ${listingId}`
    expect(ranked).toMatchObject({ sales_count: 1, popularity_30d: 1 })

    const report = await market.routes.community.report(stranger, { targetType: 'listing', targetId: listingId, reason: 'plagiarism', details: 'Copied' })
    await expect(market.routes.community.report(stranger, { targetType: 'listing', targetId: listingId, reason: 'plagiarism' })).rejects.toMatchObject({ code: 'MARKET_REPORT_DUPLICATE' })
    const resolved = await market.admin.resolveReport(admin, report.id, { action: 'remove', resolution: 'Upheld', revokeLicenses: true, refund: true }, 'zh-Hans')
    expect(resolved.status).toBe('actioned')
    const [after] = await client<{ status: string; refund_amount: string }[]>`select status, refund_amount from market_purchases where id = ${purchase.id}`
    expect(after).toMatchObject({ status: 'revoked' })
    expect(Number(after!.refund_amount)).toBe(1)
    await expect(market.routes.purchases.purchase(rich, listingId, 1)).rejects.toMatchObject({ code: 'MARKET_LISTING_UNAVAILABLE' })
  })

  test('routes list published cards and buy through HTTP', async () => {
    const listingId = await publishListing({ price: 0, visibility: 'public', title: 'Via HTTP' })
    sessionActor = buyer
    const list = await app.request('/market/listings?kind=studio&sort=latest', { headers: { Authorization: 'Bearer test' } })
    expect(list.status).toBe(200)
    const body = await list.json() as { items: Array<{ id: string; owned: boolean }> }
    expect(body.items.some(item => item.id === listingId)).toBe(true)
    const bought = await app.request(`/market/listings/${listingId}/purchase`, {
      method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedPrice: 0 }),
    })
    expect(bought.status).toBe(201)
    const unauthenticated = await app.request('/market/listings?kind=studio')
    expect(unauthenticated.status).toBe(401)
  })

  test('draft, pending, rejected and withdrawn listings keep a usable seller cover', async () => {
    const publishedId = await publishListing({ price: 0, visibility: 'hidden' })
    const sourcePackageId = (await market.routes.seller.detail(seller, publishedId)).draft.sourcePackageId!
    const created = await market.routes.seller.create(seller, { kind: 'studio', draft: {
      sourcePackageId, title: 'Draft with cover', summary: 'Saved before submission', price: 0, visibility: 'hidden',
      cover: { cardMediaId: 'draft-card', heroMediaId: 'draft-hero' },
    } })
    expect(created.canDelete).toBe(true)
    const card = (await market.routes.seller.listings(seller, undefined, 100)).items.find(item => item.id === created.id)!
    expect(card.title).toBe('Draft with cover')
    expect(card.cover?.card).toBe('/api/media-objects/draft-card/content')
    const pending = await market.routes.seller.submit(seller, created.id)
    expect(pending.canDelete).toBe(false)
    expect(pending.cover?.card).toContain(`/versions/${pending.pendingVersion!.id}/cover/card`)
    const adminCard = (await market.admin.listings(admin, { limit: 100, featured: undefined })).items.find(item => item.id === created.id)!
    expect(adminCard.cover).toEqual(pending.cover)
    const queue = (await market.admin.queue(operator, undefined, 100)).items.find(item => item.listingId === created.id)!
    expect(queue.cover).toEqual(pending.cover)
    await market.admin.decide(admin, pending.pendingVersion!.id, { decision: 'reject', reason: 'Please revise' })
    expect((await market.routes.seller.detail(seller, created.id)).cover).toEqual(pending.cover)
    expect(await market.routes.seller.discardDraft(seller, created.id)).toBe(false)
    expect((await market.routes.seller.detail(seller, created.id)).archivedAt).not.toBeNull()
    await market.routes.seller.setArchived(seller, created.id, false)
    const again = await market.routes.seller.submit(seller, created.id)
    const withdrawn = await market.routes.seller.withdraw(seller, created.id)
    expect(withdrawn.cover?.card).toContain('draft-card')
    expect(withdrawn.pendingVersion).toBeUndefined()
    expect(again.pendingVersion).toBeDefined()
  })

  test('old contents only withdrawn or rejected versions point at are removed with those versions; live ones stay', async () => {
    const publishedId = await publishListing({ price: 0, visibility: 'hidden', title: 'Kept content' })
    const own = await packages.createPackageWithModules({
      accountId: seller.accountId, description: 'Withdrawn method', id: `prompt_package_${crypto.randomUUID()}`, isActive: false,
      name: 'Withdrawn method', timestamp: new Date().toISOString(),
      modules: [{ chainKey: 'conversation.general', locale: 'zh-Hans', items: [{ name: 'Tone', content: `Only here. ${crypto.randomUUID()}`, isEnabled: true }] }],
    })
    const created = await market.routes.seller.create(seller, { kind: 'studio', draft: {
      sourcePackageId: `${own.id}@zh-Hans`, title: 'Withdrawn content', summary: 'Submitted, then withdrawn', price: 0, visibility: 'hidden',
      cover: { cardMediaId: 'withdrawn-card', heroMediaId: 'withdrawn-hero' },
    } })
    await market.routes.seller.submit(seller, created.id)
    await market.routes.seller.withdraw(seller, created.id)
    const versionsOf = (listingId: string) => client<{ id: string; status: string; content_id: string }[]>`
      select id, status, content_id from market_listing_versions where listing_id = ${listingId}`
    const [withdrawn] = await versionsOf(created.id)
    const [approved] = await versionsOf(publishedId)
    expect([withdrawn!.status, approved!.status]).toEqual(['withdrawn', 'approved'])
    // Both are old enough; only the withdrawn one is unreferenced.
    for (const version of [withdrawn!, approved!]) {
      await client`update market_contents set created_at = now() - interval '60 days' where id = ${version.content_id}`
      await client`update market_listing_versions set submitted_at = now() - interval '60 days' where id = ${version.id}`
    }
    const removed = await new MarketRepository(db).deleteOrphanContents(new Date(Date.now() - 30 * 86_400_000), 200)
    expect(removed).toBeGreaterThanOrEqual(1)
    expect(await versionsOf(created.id)).toHaveLength(0)
    expect(withdrawn!.content_id).not.toBe(approved!.content_id)
    expect(await client`select 1 from market_contents where id = ${withdrawn!.content_id}`).toHaveLength(0)
    expect(await client`select 1 from market_contents where id = ${approved!.content_id}`).toHaveLength(1)
    expect((await market.routes.seller.detail(seller, publishedId)).status).toBe('published')
  })

  test('review submissions still require an explicit originality declaration at the API boundary', async () => {
    const created = await market.routes.seller.create(seller, { kind: 'studio', draft: { title: 'Not declared' } })
    sessionActor = seller
    for (const input of [{}, { originalDeclared: false }]) {
      const response = await app.request(`/market/seller/listings/${created.id}/submit`, {
        method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      })
      expect(response.status).toBe(400)
    }
    expect(await market.routes.seller.detail(seller, created.id)).toMatchObject({ status: 'draft', archivedAt: null, versions: [] })
    await market.routes.seller.deleteListing(seller, created.id)
  })

  test('abandoning a never-submitted draft archives its content and cover until explicitly deleted', async () => {
    const input = { title: 'Recover this draft', summary: 'Keep the unsent content', cover: { cardMediaId: 'abandoned-card', heroMediaId: 'abandoned-hero' } }
    const created = await market.routes.seller.create(seller, { kind: 'studio', draft: input })
    sessionActor = seller
    const response = await app.request(`/market/seller/listings/${created.id}/draft`, { method: 'DELETE', headers: { Authorization: 'Bearer test' } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ deleted: false })
    const archived = await market.routes.seller.detail(seller, created.id)
    expect(archived).toMatchObject({ status: 'draft', draft: input, canDelete: true })
    expect(archived.archivedAt).not.toBeNull()
    expect((await market.routes.seller.listings(seller, undefined, 100)).items.some(item => item.id === created.id)).toBe(false)
    expect((await market.routes.seller.listings(seller, undefined, 100, true)).items.some(item => item.id === created.id)).toBe(true)
    expect(discarded).not.toContain('abandoned-card')
    await expect(market.routes.seller.saveDraft(seller, created.id, input)).rejects.toMatchObject({ code: 'MARKET_STATE_CONFLICT' })
    const restored = await market.routes.seller.setArchived(seller, created.id, false)
    expect(restored).toMatchObject({ status: 'draft', archivedAt: null, draft: input })
    await market.routes.seller.deleteListing(seller, created.id)
    await expect(market.routes.seller.detail(seller, created.id)).rejects.toMatchObject({ status: 404 })
    expect(discarded).toContain('abandoned-card')
  })

  test('discarding edits on a published listing preserves its status, version and buyer access', async () => {
    const id = await publishListing({ price: 0, visibility: 'hidden', title: 'Keep this listing live' })
    const purchase = await market.routes.purchases.purchase(buyer, id, 0)
    const before = await market.routes.seller.detail(seller, id)
    await market.routes.seller.saveDraft(seller, id, { ...before.draft, title: 'Unsent edit', cover: { cardMediaId: 'unsent-card', heroMediaId: 'unsent-hero' } })
    expect(await market.routes.seller.discardDraft(seller, id)).toBe(false)
    expect(await market.routes.seller.detail(seller, id)).toMatchObject({ status: 'published', archivedAt: null, title: before.title, versions: before.versions, draft: { title: before.draft.title } })
    expect((await market.routes.catalog.detail(buyer, id, 'zh-Hans')).purchase?.id).toBe(purchase.id)
    expect(discarded).toContain('unsent-card')
  })

  test('archive and restore are seller-scoped, paginated and preserve buyer access', async () => {
    const archivedDraft = await market.routes.seller.create(seller, { kind: 'studio', draft: { title: 'Older archive' } })
    await market.routes.seller.setArchived(seller, archivedDraft.id, true)
    const id = await publishListing({ price: 0, visibility: 'public', title: 'Keep the buyer licence' })
    const purchase = await market.routes.purchases.purchase(buyer, id, 0)
    await expect(market.routes.seller.setArchived(seller, id, true)).rejects.toMatchObject({ code: 'MARKET_STATE_CONFLICT' })
    await expect(market.routes.seller.deleteListing(seller, id)).rejects.toMatchObject({ code: 'MARKET_STATE_CONFLICT' })
    await market.routes.seller.delist(seller, id)
    const headers = { Authorization: 'Bearer test' }
    sessionActor = stranger
    expect((await app.request(`/market/seller/listings/${id}/archive`, { method: 'POST', headers })).status).toBe(404)
    sessionActor = seller
    expect((await app.request(`/market/seller/listings/${id}/archive`, { method: 'POST', headers })).status).toBe(200)
    const active = await (await app.request('/market/seller/listings?limit=100', { headers })).json() as { items: Array<{ id: string }> }
    const archived = await (await app.request('/market/seller/listings?archived=true&limit=1', { headers })).json() as { items: Array<{ id: string; archivedAt: string }>; nextCursor?: string }
    expect(active.items.some(item => item.id === id)).toBe(false)
    expect(archived.items[0]).toMatchObject({ id, archivedAt: expect.any(String) })
    expect(archived.nextCursor).toBeDefined()
    const next = await market.routes.seller.listings(seller, archived.nextCursor, 1, true)
    expect(next.items[0]?.id).toBe(archivedDraft.id)
    expect(next.nextCursor).toBeUndefined()
    expect((await market.routes.catalog.detail(buyer, id, 'zh-Hans')).purchase?.id).toBe(purchase.id)
    await expect(market.routes.seller.relist(seller, id)).rejects.toMatchObject({ code: 'MARKET_STATE_CONFLICT' })
    await expect(market.routes.seller.saveDraft(seller, id, { title: 'Changed' })).rejects.toMatchObject({ code: 'MARKET_STATE_CONFLICT' })
    expect((await app.request(`/market/seller/listings/${id}/unarchive`, { method: 'POST', headers })).status).toBe(200)
    expect((await market.routes.seller.detail(seller, id)).status).toBe('delisted')
    expect((await market.routes.seller.detail(seller, id)).archivedAt).toBeNull()
    await market.routes.seller.deleteListing(seller, archivedDraft.id)
  })

  test('only never-submitted drafts can be deleted; pending review cannot be archived', async () => {
    const draft = await market.routes.seller.create(seller, { kind: 'studio', draft: { title: 'Delete me', cover: { cardMediaId: 'delete-card', heroMediaId: 'delete-hero' } } })
    await market.routes.seller.setArchived(seller, draft.id, true)
    sessionActor = stranger
    const headers = { Authorization: 'Bearer test' }
    expect((await app.request(`/market/seller/listings/${draft.id}`, { method: 'DELETE', headers })).status).toBe(404)
    sessionActor = seller
    expect((await app.request(`/market/seller/listings/${draft.id}`, { method: 'DELETE', headers })).status).toBe(200)
    expect(discarded).toContain('delete-card')
    await expect(market.routes.seller.detail(seller, draft.id)).rejects.toMatchObject({ status: 404 })
    const publishedId = await publishListing({ price: 0, visibility: 'hidden' })
    const submitted = await market.routes.seller.submit(seller, publishedId)
    await market.routes.seller.delist(seller, publishedId)
    await expect(market.routes.seller.setArchived(seller, publishedId, true)).rejects.toMatchObject({ code: 'MARKET_STATE_CONFLICT' })
    expect((await market.routes.seller.detail(seller, publishedId)).pendingVersion?.id).toBe(submitted.pendingVersion?.id)
  })

  test('removed listings can be archived and restored without undoing moderation or changing buyer orders', async () => {
    const id = await publishListing({ price: 0, visibility: 'hidden', title: 'Archive a removed listing' })
    const purchase = await market.routes.purchases.purchase(buyer, id, 0)
    await market.admin.listingAction(admin, id, { action: 'remove', reason: 'Removed by moderation', revokeLicenses: false, refund: false })
    const before = await market.routes.seller.detail(seller, id)
    await expect(market.routes.seller.setArchived(stranger, id, true)).rejects.toMatchObject({ status: 404 })
    const archived = await market.routes.seller.setArchived(seller, id, true)
    expect(archived.status).toBe('removed')
    expect(archived.archivedAt).not.toBeNull()
    expect((await market.routes.seller.listings(seller, undefined, 100)).items.some(item => item.id === id)).toBe(false)
    expect((await market.routes.seller.listings(seller, undefined, 100, true)).items.some(item => item.id === id)).toBe(true)
    const restored = await market.routes.seller.setArchived(seller, id, false)
    expect(restored).toMatchObject({ status: 'removed', archivedAt: null, versions: before.versions })
    await expect(market.routes.seller.relist(seller, id)).rejects.toMatchObject({ code: 'MARKET_STATE_CONFLICT' })
    await expect(market.routes.seller.saveDraft(seller, id, { title: 'Cannot edit' })).rejects.toMatchObject({ code: 'MARKET_STATE_CONFLICT' })
    const [order] = await client<{ status: string }[]>`select status from market_purchases where id = ${purchase.id}`
    expect(order?.status).toBe('active')
  })

  test('concurrent submission and archive cannot leave an archived listing awaiting review', async () => {
    const publishedId = await publishListing({ price: 0, visibility: 'hidden' })
    const input = (await market.routes.seller.detail(seller, publishedId)).draft
    const created = await market.routes.seller.create(seller, { kind: 'studio', draft: input })
    const outcomes = await Promise.allSettled([
      market.routes.seller.submit(seller, created.id),
      market.routes.seller.setArchived(seller, created.id, true),
    ])
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const detail = await market.routes.seller.detail(seller, created.id)
    expect(Boolean(detail.archivedAt)).not.toBe(Boolean(detail.pendingVersion))
  })

  test('operators delete tags from current listings and drafts without changing historical versions or reviving deleted tags', async () => {
    const removed = await market.admin.createTag(admin, { nameZhHans: '待删除标签', nameEn: 'Remove me', scope: 'both' })
    const kept = await market.admin.createTag(admin, { nameZhHans: '保留标签', nameEn: 'Keep me', scope: 'both' })
    const listingId = await publishListing({ price: 0, visibility: 'public', title: 'Tag cleanup' })
    const draft = { ...(await market.routes.seller.detail(seller, listingId)).draft, tagIds: [removed.id, kept.id] }
    await market.routes.seller.saveDraft(seller, listingId, draft)
    const published = await market.routes.seller.submit(seller, listingId)
    await market.admin.decide(admin, published.pendingVersion!.id, { decision: 'approve' })
    await market.routes.seller.saveDraft(seller, listingId, draft)
    const pending = await market.routes.seller.submit(seller, listingId)
    await market.routes.seller.saveDraft(seller, listingId, draft)
    const draftOnly = await market.routes.seller.create(seller, { kind: 'studio', draft })
    const empty = await market.routes.seller.create(seller, { kind: 'studio', draft: {} })
    const path = `/admin/market/tags/${removed.id}`
    const headers = { Authorization: 'Bearer test' }
    expect((await app.request(path, { method: 'DELETE' })).status).toBe(401)
    sessionActor = seller
    expect((await app.request(path, { method: 'DELETE', headers })).status).toBe(403)
    expect((await market.admin.tags(admin)).some(tag => tag.id === removed.id)).toBe(true)
    sessionActor = operator
    const response = await app.request(path, { method: 'DELETE', headers })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ deleted: true })
    expect((await market.admin.tags(admin)).some(tag => tag.id === removed.id)).toBe(false)
    expect((await market.routes.catalog.tags('zh-Hans')).some(tag => tag.id === removed.id)).toBe(false)
    for (const id of [listingId, draftOnly.id]) {
      const [row] = await client<{ tag_ids: string[]; draft: { tagIds: string[]; title: string } }[]>`select tag_ids, draft from market_listings where id = ${id}`
      expect(row!.tag_ids).not.toContain(removed.id)
      expect(row!.draft.tagIds).toEqual([kept.id])
      expect(row!.draft.title).toBe(draft.title!)
    }
    expect((await market.routes.seller.detail(seller, empty.id)).draft).toEqual({})
    const [history] = await client<{ tag_ids: string[] }[]>`select tag_ids from market_listing_versions where id = ${pending.pendingVersion!.id}`
    expect(history!.tag_ids).toEqual([removed.id, kept.id])
    await market.admin.decide(admin, pending.pendingVersion!.id, { decision: 'approve' })
    const [approved] = await client<{ tag_ids: string[] }[]>`select tag_ids from market_listings where id = ${listingId}`
    expect(approved!.tag_ids).toEqual([kept.id])
    expect((await market.routes.seller.saveDraft(seller, listingId, draft)).draft.tagIds).toEqual([kept.id])
    const [audit] = await client<{ actor_user_id: string; before: { nameEn: string } }[]>`select actor_user_id, before from market_moderation_events where action = 'tag.delete' and target_id = ${removed.id}`
    expect(audit).toMatchObject({ actor_user_id: operator.userId, before: { nameEn: 'Remove me' } })
    expect((await app.request(path, { method: 'DELETE', headers })).status).toBe(404)
  })

  test('admin listing pages exclude removed products unless that status is explicitly selected', async () => {
    const id = await publishListing({ price: 0, visibility: 'public', title: 'Removed filter regression' })
    await market.admin.listingAction(admin, id, { action: 'remove', reason: 'Filter test', revokeLicenses: false, refund: false })
    sessionActor = operator
    const headers = { Authorization: 'Bearer test' }
    const read = async (query: string) => {
      const response = await app.request(`/admin/market/listings?${query}`, { headers })
      expect(response.status).toBe(200)
      return response.json() as Promise<{ items: Array<{ id: string; status: string }>; nextCursor?: string }>
    }
    expect((await read('limit=100')).items.some(item => item.id === id)).toBe(false)
    expect((await read('q=Removed%20filter%20regression')).items).toEqual([])
    expect((await read('status=published&limit=100')).items.some(item => item.id === id)).toBe(false)
    const deleted = await read('status=removed&limit=1')
    expect(deleted.items).toEqual([expect.objectContaining({ id, status: 'removed' })])
    expect(deleted.nextCursor).toBeDefined()
    const next = await read(`status=removed&limit=100&cursor=${encodeURIComponent(deleted.nextCursor!)}`)
    expect(next.items.every(item => item.status === 'removed' && item.id !== id)).toBe(true)
  })
})
