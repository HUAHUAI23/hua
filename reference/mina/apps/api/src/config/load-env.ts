import { config } from 'dotenv'

// drizzle-kit loads this through drizzle.config.ts under Node, where there is no Bun global.
const standalone = typeof Bun !== 'undefined' && Bun.isStandaloneExecutable

if (process.env.MINA_ENV_FILE) {
  const result = config({ path: process.env.MINA_ENV_FILE, override: false, quiet: true })
  if (result.error) throw new Error('Cannot read the explicitly configured MINA_ENV_FILE.')
} else if (!standalone && process.env.NODE_ENV !== 'production'
  && !(process.env.NODE_ENV === 'test' && process.env.MINA_OFFLINE_TEST === 'true')) {
  config({ path: new URL('../../../../.env', import.meta.url).pathname })
}
