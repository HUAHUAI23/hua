import '../apps/api/src/config/load-env'
import { normalizePostgresUrl } from '../apps/api/src/db/database-url'
import { DEFAULT_DATABASE_URL } from '../apps/api/src/config/defaults'
// Each suite creates and drops its own isolated schema; public data is never touched.
const testUrl = normalizePostgresUrl(process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? process.env.MINA_DATABASE_URL ?? DEFAULT_DATABASE_URL)
const child = Bun.spawn(['bun', 'test', 'apps/api/src/modules/screenwriting', ...process.argv.slice(2)], {
  cwd: new URL('..', import.meta.url).pathname,
  env: { ...process.env, MINA_POSTGRES_TEST_DATABASE_URL: testUrl }, stdout: 'inherit', stderr: 'inherit',
})
process.exit(await child.exited)
