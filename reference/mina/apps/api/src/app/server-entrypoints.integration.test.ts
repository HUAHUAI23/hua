import { describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'

// These boot the actual API and Docker entrypoints inside test-offline.py's
// network/PID namespace. Cron is disabled; no chat/task endpoint is requested.
describe('production entrypoint shutdown wiring', () => {
  for (const entry of ['apps/api/src/index.ts', 'scripts/docker/start.ts']) {
    test(`${entry} exposes readiness and exits cleanly on SIGTERM before any business request`, async () => {
      if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use scripts/test-offline.py for entrypoint tests.')
      const reservation = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('unused') })
      const port = reservation.port!
      await reservation.stop(true)
      const root = resolve(import.meta.dir, '../../../..')
      const child = spawn(process.execPath, ['--no-env-file', entry], { cwd: root,
        env: { ...process.env, PORT: String(port), MINA_API_PORT: String(port), MINA_SHUTDOWN_GRACE_SECONDS: '1', MINA_SCHEDULER_ENABLED: 'false',
          MINA_S3_BUCKET: 'offline-test', MINA_S3_ENDPOINT: 'http://127.0.0.1:1', MINA_S3_ACCESS_KEY_ID: 'offline-test', MINA_S3_SECRET_ACCESS_KEY: 'offline-test' },
        stdio: ['ignore', 'pipe', 'pipe'] })
      let output = ''
      const capture = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-32_000) }
      child.stdout.on('data', capture); child.stderr.on('data', capture)
      const exit = new Promise<{ code: number | null; signal: string | null }>((done, reject) => {
        child.once('error', reject); child.once('close', (code, signal) => done({ code, signal }))
      })
      const watchdog = setTimeout(() => child.kill('SIGKILL'), 15_000)
      try {
        let ready = false
        for (let attempt = 0; attempt < 400; attempt++) {
          if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Entrypoint exited before readiness: ${output}`)
          const response = await fetch(`http://127.0.0.1:${port}/api/health/ready`).catch(() => undefined)
          if (response) {
            expect(response.status).toBe(200)
            expect(await response.json()).toEqual({ status: 'ok' })
            ready = true; break
          }
          await new Promise(done => setTimeout(done, 20))
        }
        expect(ready).toBe(true)
        child.kill('SIGTERM')
        const result = await exit
        if (result.code !== 0) throw new Error(`Shutdown failed (${JSON.stringify(result)}): ${output}`)
        expect(result.signal).toBeNull()
      } finally {
        clearTimeout(watchdog)
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        await exit
      }
    }, 20_000)
  }
})
