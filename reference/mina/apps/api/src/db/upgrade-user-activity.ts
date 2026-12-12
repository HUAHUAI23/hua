import type { Sql } from 'postgres'

/** Creates the bounded, once-per-user-per-UTC-day visit ledger. */
export async function upgradeUserActivity(client: Sql) {
  await client`CREATE TABLE IF NOT EXISTS user_activity_visits (
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    visit_date date NOT NULL,
    first_visited_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT user_activity_visits_pk PRIMARY KEY (user_id, visit_date)
  )`
  await client`CREATE INDEX CONCURRENTLY IF NOT EXISTS user_activity_visits_date_user_idx ON user_activity_visits (visit_date, user_id)`
}
