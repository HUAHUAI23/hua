/**
 * Check that an application in real model mode sends its requests to the service of a saved connection. The service is
 * a relay stand-in on loopback; media connections require HTTPS, so each run creates its own certificate authority,
 * which the application trusts through `NODE_EXTRA_CA_CERTS`.
 */

import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { join } from 'node:path'
import { generatedThumbnail } from '../../../hua/e2e/fixtures.ts'
import { addImageConnection, closeConnectionResult, generateImage, openModelsSettings } from '../../../hua/e2e/helpers/product-ui.ts'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const TEST_PASSED = /可用，地址和密钥都已通过检查|Works\. The address and key were accepted/u

/** Create a certificate authority and a 127.0.0.1 server certificate signed by it. */
async function createCertificates(directory) {
  const file = name => join(directory, name)
  const request = name => `[req]\ndistinguished_name = subject\nprompt = no\n[subject]\nCN = ${name}\n`
  await writeFile(file('ca.cnf'), `${request('Hua acceptance CA')}[extensions]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
`)
  await writeFile(file('server.cnf'), `${request('127.0.0.1')}[extensions]
basicConstraints = CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = IP:127.0.0.1
`)
  const openssl = (...args) => { execFileSync('openssl', args, { stdio: 'pipe', timeout: 60_000, windowsHide: true }) }
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', file('ca.cnf'),
    '-extensions', 'extensions', '-keyout', file('ca.key'), '-out', file('ca.pem'))
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-config', file('server.cnf'), '-keyout', file('server.key'), '-out', file('server.csr'))
  openssl('x509', '-req', '-days', '2', '-in', file('server.csr'), '-CA', file('ca.pem'), '-CAkey', file('ca.key'),
    '-CAcreateserial', '-extfile', file('server.cnf'), '-extensions', 'extensions', '-out', file('server.pem'))
  return { authority: file('ca.pem'), key: await readFile(file('server.key')), cert: await readFile(file('server.pem')) }
}

/**
 * Start the relay stand-in, which lists one image model and answers image generations.
 * @param {string} directory Existing directory receiving the certificate files.
 * @returns {Promise<{ baseUrl: string, env: Record<string, string>, requests: { method?: string, path?: string, authorization?: string }[], close: () => Promise<void> }>} Address for the connection form, environment the application needs to trust it, and the requests received so far.
 */
export async function startRelayVendor(directory) {
  const { authority, key, cert } = await createCertificates(directory)
  const requests = []
  const server = createServer({ key, cert }, (request, response) => {
    const { method, url: path } = request
    requests.push({ method, path, authorization: request.headers.authorization })
    request.resume()
    const body = method === 'GET' && path === '/v1/models' ? { object: 'list', data: [{ id: 'gpt-image-1' }] }
      : method === 'POST' && path === '/v1/images/generations' ? { data: [{ b64_json: PNG }] }
        : undefined
    response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}))
  })
  await new Promise((resolve, reject) => { server.once('error', reject).listen(0, '127.0.0.1', resolve) })
  return {
    baseUrl: `https://127.0.0.1:${String(server.address().port)}/v1`,
    env: { NODE_EXTRA_CA_CERTS: authority },
    requests,
    close: () => new Promise((resolve) => {
      server.closeAllConnections()
      server.close(() => { resolve() })
    }),
  }
}

/** Require that the relay received this request with the saved key. */
function requireRequest(relay, method, path, apiKey) {
  if (!relay.requests.some(entry => entry.method === method && entry.path === path && entry.authorization === `Bearer ${apiKey}`)) {
    const received = relay.requests.map(entry => `${String(entry.method)} ${String(entry.path)}`).join(', ') || 'nothing'
    throw new Error(`desktop acceptance: the relay received no ${method} ${path} with the saved key (received ${received})`)
  }
}

/**
 * Save a relay image connection through AI services, require its test to pass, then generate one image on the
 * open canvas. Both must reach the relay with the entered key.
 * @param {any} page Playwright page showing an empty canvas.
 * @param {Awaited<ReturnType<typeof startRelayVendor>>} relay Running relay stand-in.
 * @param {string} apiKey Disposable key.
 */
export async function generateThroughRelay(page, relay, apiKey) {
  const settings = await openModelsSettings(page)
  const dialog = await addImageConnection(page, { vendor: /^OpenAI/u, apiKey, relayUrl: relay.baseUrl })
  const result = await dialog.getByTestId('connection-test-result').innerText()
  if (!TEST_PASSED.test(result)) throw new Error(`desktop acceptance: the relay connection test did not pass: ${result}`)
  requireRequest(relay, 'GET', '/v1/models', apiKey)
  await closeConnectionResult(dialog)
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden', timeout: 15_000 })
  const image = (await generateImage(page, '画一只猫', 'image/openai/gpt-image-1')).getByRole('img')
  await image.waitFor({ state: 'visible', timeout: 60_000 })
  await generatedThumbnail(image)
  requireRequest(relay, 'POST', '/v1/images/generations', apiKey)
}
