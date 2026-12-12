import type { Sql } from 'postgres'

/** Repeatable upgrade for seller-only organization of existing market listings. */
export async function upgradeMarketListingArchive(client: Sql) {
  await client`ALTER TABLE market_listings ADD COLUMN IF NOT EXISTS seller_archived_at timestamp with time zone`
  await client`CREATE INDEX CONCURRENTLY IF NOT EXISTS market_listings_seller_archive_idx
    ON market_listings (seller_account_id, (seller_archived_at is not null), updated_at desc, id desc)`
}
