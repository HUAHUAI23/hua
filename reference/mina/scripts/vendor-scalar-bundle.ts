/*
 * Refreshes the vendored Scalar API reference bundle.
 *
 * The bundle is a single self-contained browser build that `/docs` loads. It is
 * committed rather than installed because `@scalar/api-reference` is a Vue
 * application: depending on it drags 300+ packages and a second copy of zod into
 * the workspace, which conflicts with the catalog version during typecheck. We
 * only ever need one static file out of that package, so the file is what we
 * keep.
 *
 * Run `bun run vendor:scalar` after bumping the version below, then commit the
 * result. Nothing in the running product fetches this URL.
 */
import { fileURLToPath } from 'node:url'

const version = '1.67.0'
const source = `https://cdn.jsdelivr.net/npm/@scalar/api-reference@${version}/dist/browser/standalone.js`
const target = fileURLToPath(new URL('../apps/api/vendor/scalar/standalone.js', import.meta.url))

const response = await fetch(source)

if (!response.ok) {
  throw new Error(`Failed to download ${source}: ${response.status} ${response.statusText}`)
}

const bundle = new Uint8Array(await response.arrayBuffer())

if (bundle.byteLength === 0) {
  throw new Error(`Downloaded an empty bundle from ${source}`)
}

await Bun.write(target, bundle)

const digest = new Bun.CryptoHasher('sha256').update(bundle).digest('hex')

console.log(`Vendored @scalar/api-reference@${version}`)
console.log(`  bytes:  ${bundle.byteLength}`)
console.log(`  sha256: ${digest}`)
console.log(`  target: ${target}`)
