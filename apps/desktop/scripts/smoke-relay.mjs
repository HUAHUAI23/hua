/**
 * Check that an application in real model mode sends its requests to the service of a saved connection. The service is
 * a relay stand-in on loopback; media connections require HTTPS, so each run creates its own certificate authority,
 * which the application trusts through `NODE_EXTRA_CA_CERTS`.
 */

import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { MOCK_PNG_BASE64 } from '../../../hua/e2e/fixtures/three-shot-media.ts'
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

/** Only return an edited image if the client sent the original reference as a multipart file. */
async function editImage(request, response) {
  const body = await buffer(request)
  const form = await new Response(body, { headers: { 'content-type': request.headers['content-type'] } }).formData()
  const file = form.get('image[]')
  if (!(file instanceof File) || file.type !== 'image/png' ||
    Buffer.from(await file.arrayBuffer()).toString('base64') !== MOCK_PNG_BASE64.scene) {
    response.writeHead(400).end()
    return
  }
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ b64_json: MOCK_PNG_BASE64.shot1 }] }))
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
    if (method === 'POST' && path === '/v1/images/edits') {
      void editImage(request, response).catch(() => { response.writeHead(400).end() })
      return
    }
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
 * Test a saved relay connection, generate an image and edit with a reference on the open canvas.
 * Each request must reach the relay with the entered key.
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

  const original = await image.getAttribute('src')
  const composer = page.getByTestId('generation-composer')
  const slot = composer.locator('[data-media-slot="inputImages"]')
  await slot.locator('input[type=file]').setInputFiles({
    name: 'scene.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
  })
  await slot.locator('img').waitFor({ state: 'visible' })
  await composer.getByTestId('node-run-button').click()
  await page.waitForFunction(previous => {
    const current = document.querySelector('.react-flow__node-image_generation img')?.getAttribute('src')
    return current && current !== previous
  }, original, { timeout: 60_000 })
  await generatedThumbnail(image)
  requireRequest(relay, 'POST', '/v1/images/edits', apiKey)
}
