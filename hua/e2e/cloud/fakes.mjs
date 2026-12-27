/** The compose fixture binds a container port. Keep the same routes on a private loopback port. */
const serve = Bun.serve
Bun.serve = options => serve({ ...options, hostname: '127.0.0.1', port: Number(process.env.HUA_CLOUD_FAKES_PORT) })
await import('../../../cloud/gateway/local/fakes.ts')
