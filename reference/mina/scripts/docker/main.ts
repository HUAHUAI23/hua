import { join } from 'node:path'

process.env.NODE_ENV ??= 'production'

const command = process.argv[2]
if (command === '--help') {
  console.log('Mina server\n  mina-server [serve]\n  mina-server migrate --help\n  mina-server --check-assets\n  mina-server --healthcheck\n  mina-server --version')
} else if (command === '--version') {
  console.log(`Mina (Bun ${Bun.version})`)
} else if (command === '--healthcheck') {
  try {
    const port = process.env.PORT ?? process.env.MINA_API_PORT ?? '3000'
    const response = await fetch(`http://127.0.0.1:${port}/api/health/live`, { signal: AbortSignal.timeout(3000) })
    process.exitCode = response.ok ? 0 : 1
  } catch { process.exitCode = 1 }
} else if (command === '--check-assets') {
  if (!Bun.isStandaloneExecutable) throw new Error('Run the compiled binary to check embedded resources.')
  for (const name of ['web/index.html', 'scalar/standalone.js', 'db/knowledge-invariants.sql']) {
    const file = Bun.file(join(import.meta.dir, 'mina-assets', name))
    if (!(await file.exists()) || file.size === 0) throw new Error(`Embedded resource missing: ${name}`)
  }
  const forbidden = (Bun.embeddedFiles as File[]).filter(file => /(?:^|\/)(?:node_modules|\.env[^/]*)(?:\/|$)|\.(?:tsx?|map)$/.test(file.name))
  if (forbidden.length) throw new Error(`Forbidden embedded resources: ${forbidden.map(file => file.name).join(', ')}`)
  console.log('Embedded web, Scalar and database resources verified.')
} else if (command === 'migrate') {
  const { migrate } = await import('./migrate')
  await migrate()
} else if (command === undefined || command === 'serve') {
  await import('./start')
} else {
  console.error(`Unknown command: ${command}. Run mina-server --help.`)
  process.exitCode = 1
}
