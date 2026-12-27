/** Loopback-only update feeds and deterministic transport failures for Electron qualification. */
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { ClientReleaseSource } from '../../lib/types/client-release.js'
import { UpdateState } from '../../lib/types/update-state.js'

/**
 * Allocate a private listener with request barriers and no remote publication.
 * @returns {Promise<object>} Feed URL, scenario controls, observations, and awaited disposal.
 */
export async function createUpdateServer() {
  const payload = Buffer.alloc(256 * 1024, 0x5a)
  const sha256 = createHash('sha256').update(payload).digest('hex')
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const kid = 'local'
  const artifact = '/client/' + sha256
  const requests = []
  const failures = []
  let mode = 'healthy'
  let version = '1.0.1-nightly.1'
  let policyMode = 'clear'
  let gate = Promise.withResolvers()
  let arrived = Promise.withResolvers()
  let origin
  const server = createServer((request, response) => {
    const { pathname: path, searchParams } = new URL(request.url, origin)
    requests.push(path)
    const selectedMode = mode
    const selectedGate = gate
    response.setHeader('Cache-Control', 'no-store')
    void (async () => {
      assert.equal(request.headers.authorization, undefined)
      assert.equal(request.headers.cookie, undefined)
      if (path === '/v1/client/latest') {
        assert.equal(searchParams.get('platform'), 'windows')
        assert.equal(searchParams.get('arch'), 'x64')
        assert.equal(request.headers['x-client-platform'], 'windows')
        assert.ok(request.headers['x-client-version'])
        assert.ok(request.headers['x-hua-device-id'])
        if (selectedMode === 'feed-stall') return
        if (policyMode === 'failure') { response.writeHead(503).end(); return }
        if (selectedMode === 'feed-404') { response.writeHead(404).end('{"code":"HUA_CLIENT_NOT_FOUND"}'); return }
        if (selectedMode === 'feed-429') { response.writeHead(429, { 'Retry-After': '30' }).end(); return }
        if (selectedMode === 'hold-check') { arrived.resolve(); await selectedGate.promise }
        const body = {
          platform: 'windows', arch: 'x64', channel: searchParams.get('channel'), version,
          minimum_version: selectedMode === 'minimum' ? version : '0.0.0', mandatory: policyMode === 'force',
          notes: '', url: origin.replace('http:', 'https:') + artifact,
          length: String(payload.length + Number(selectedMode === 'wrong-length')),
          sha256, published_at: '2026-09-10T00:00:00.000Z', kid,
        }
        const signature = sign(null, Buffer.from(JSON.stringify(body)), privateKey).toString('base64url')
        if (selectedMode === 'invalid-manifest') body.mandatory = !body.mandatory
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ ...body, signature }))
        return
      }
      assert.equal(path, artifact)
      assert.equal(request.headers['x-hua-device-id'], undefined)
      if (selectedMode === 'download-404') { response.writeHead(404).end(); return }
      response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': payload.length })
      if (selectedMode === 'download-stall') { response.write(payload.subarray(0, 1024)); return }
      if (selectedMode === 'corrupt') { response.end(Buffer.alloc(payload.length, 0x21)); return }
      if (selectedMode === 'disconnect') {
        response.write(payload.subarray(0, 1024), () => response.destroy())
        return
      }
      if (selectedMode === 'hold-download') {
        response.write(payload.subarray(0, 1024))
        arrived.resolve()
        await selectedGate.promise
        if (!response.destroyed) response.end(payload.subarray(1024))
        return
      }
      response.end(payload)
    })().catch(error => { failures.push(String(error)); response.destroy() })
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  origin = `http://127.0.0.1:${server.address().port}`
  return {
    payload, requests, failures, artifact,
    source(updater, directory, currentVersion, timeoutMs = 60_000) {
      const state = new UpdateState(directory)
      const trustedOrigin = origin.replace('http:', 'https:')
      const cloud = {
        environment: 'staging', apiBaseUrl: origin, artifactOrigins: [trustedOrigin],
        catalogPublicKeys: [{ kid, x: publicKey.export({ format: 'jwk' }).x }],
      }
      // The signed URL remains HTTPS. Only this fixture maps its exact loopback object to HTTP.
      const download = updater.httpExecutor.download.bind(updater.httpExecutor)
      updater.httpExecutor.download = (url, ...args) => {
        assert.equal(url.href, trustedOrigin + artifact)
        return download(new URL(artifact, origin), ...args)
      }
      return (channel, signal) => new ClientReleaseSource(cloud, {
        platform: 'windows', arch: 'x64', currentVersion, channel,
      }, state).check(AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]))
    },
    policy(next) { policyMode = next },
    select(nextMode, nextVersion = '1.0.1-nightly.1') {
      gate.resolve()
      gate = Promise.withResolvers()
      arrived = Promise.withResolvers()
      mode = nextMode
      version = nextVersion
    },
    arrived: () => arrived.promise,
    release: () => gate.resolve(),
    async close() {
      gate.resolve()
      const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      server.closeAllConnections()
      await closed
    },
  }
}
