/** Inspect the browser assets shipped by the default Hua profile before the runtime is sealed. */
import { createHash } from 'node:crypto'
import { globSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, relative, resolve } from 'node:path'
import type { BrandViolation } from './verify-brand.ts'

const root = resolve(import.meta.dirname, '../..')
const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@hua/hua-base']
const icons = {
  'apple-touch-icon.png': '77d30b4d38fb3e824c209fb360fc4ebffdb4a16a96d5e5056169f5fc09b09142',
  'icon-192.png': '884f8f72a9915a1f14204bb1f4118f1ce3178d989761ba290a481f9e820bbc4d',
  'icon-512.png': 'c7b828b484e599f6de213ee6dc304e38adaf64df82a6059c09c3b758032f8bfe',
  'icon-maskable-512.png': 'e20cd2b0fc4c713e6d5fb91f3b745e0ddf54add496b00fd49023f9edca78021b',
} as const
const primitives = '@deepseek-ai/dsh-client-ui-primitives'
const upstreamIcon = /FishLogo|FISH_LOGO_PATH|BrandWordmark|pixel-whale|running-whale|M22\.9168 1\.43018|dsh-wordmark-whale-clip/u
const upstreamCopy = /(?<![\w$])(?:deepseek|dsh)(?![\w$])|深度求索/iu
// Module specifiers, CSS custom properties, storage keys and provider IDs are protocol values.
const internal = /@deepseek-ai\/[\w./-]+|\bdsh[.-][a-z][\w.-]*|\bdeepseek-(?:account|official|chat-import|search-llm-request)\b|--dsw-static-deepseek-\d+|session-log-deepseek|\^dsh-/gu

/**
 * Locate residual upstream text and artwork in one built browser asset.
 * @param file - Display path of the asset.
 * @param source - Asset contents, excluding source maps.
 * @param definitions - The shared icon library defines legacy exports for other profiles.
 * @returns First offending excerpt on each affected line.
 */
export function inspectRendererAsset(file: string, source: string, definitions = false): BrandViolation[] {
  const violations: BrandViolation[] = []
  // Only generated schema descriptions and the slot catalog mention inactive plugins here.
  const normalized = file.replaceAll('\\', '/')
  if (normalized.startsWith('@deepseek-ai/dsh-api-remotes/')) {
    source = source.replace(/(?:\.describe\(|"?description"?:)(?:"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)/gu, '')
      .replaceAll('"dsh":zod.', '')
  }
  if (normalized.startsWith('@deepseek-ai/dsh-cordis-client-runner/')) {
    source = source.replaceAll('browser sharing the same DSH home', '')
      .replaceAll("client-ui-brand-official PixelWhale id 'pixel-whale'", '')
  }
  const decoded = source.replace(/\\u([\da-f]{4})/giu, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
  for (const [index, line] of decoded.split('\n').entries()) {
    const text = line.replace(internal, '')
    const hit = upstreamCopy.exec(text) ?? (definitions ? null : upstreamIcon.exec(text))
    if (hit) violations.push({ file, line: index + 1, text: text.slice(Math.max(0, hit.index - 32), hit.index + 65) })
  }
  return violations
}

/**
 * Resolve a profile plugin to the package whose client manifest needs inspection.
 * @param plugin - Cordis plugin name, possibly with an export subpath.
 * @param platform - Target OS of the desktop runtime.
 * @returns Package name, or undefined for a native provider excluded from this target.
 */
export function rendererPackageName(plugin: string, platform: NodeJS.Platform): string | undefined {
  const name = plugin.split('/').slice(0, plugin.startsWith('@') ? 2 : 1).join('/')
  if (name === '@deepseek-ai/dsh-cua-macos' && platform !== 'darwin') return undefined
  if (name === '@deepseek-ai/dsh-cua-windows' && platform !== 'win32') return undefined
  return name
}

/**
 * Scan the Web shell and every enabled browser entry in the installed profile.
 * @param modules - Materialized runtime node_modules, or the workspace dependency tree for local verification.
 * @param platform - Target OS, defaulting to the current OS for local verification.
 * @returns Renderer violations. Missing required artifacts abort verification.
 */
export function findRendererViolations(modules = join(root, 'node_modules/.pnpm/node_modules'), platform = process.platform): BrandViolation[] {
  const require = createRequire(join(root, 'packages/boot/app-boot/package.json'))
  const boot: typeof import('@deepseek-ai/dsh-app-boot') = require('@deepseek-ai/dsh-app-boot')
  const layers = bundles.flatMap(name => {
    const dir = join(modules, name)
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return boot.bundlePatchPaths(dir, manifest.dsh.bundle).map(path => boot.loadOverlayPatches('verify-brand', path))
  })
  const clients = new Map<string, string>()
  for (const entry of boot.composeEntries(layers)) {
    if (entry.disabled === true) continue
    const name = rendererPackageName(entry.name, platform)
    if (name === undefined) continue
    const manifest = JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8'))
    if (manifest.dsh?.client) clients.set(name, basename(manifest.exports['./client'].default))
  }
  for (const name of ['@hua/ui-brand', '@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-sidebar']) {
    if (!clients.has(name)) throw new Error(`verify-brand: missing client ${name}`)
  }
  const violations: BrandViolation[] = []
  const web = join(modules, '@deepseek-ai/dsh-web-frontend/dist')
  const artwork = readFileSync(join(root, 'hua/brand/assets/hua-icon.svg'), 'utf8').replaceAll('\r\n', '\n')
  for (const icon of ['favicon.svg', 'favicon-dark.svg']) {
    if (readFileSync(join(web, icon), 'utf8').replaceAll('\r\n', '\n') !== artwork) {
      violations.push({ file: icon, line: 1, text: 'Expected the Hua product icon' })
    }
  }
  for (const [icon, digest] of Object.entries(icons)) {
    if (createHash('sha256').update(readFileSync(join(web, icon))).digest('hex') !== digest) {
      violations.push({ file: icon, line: 1, text: 'Unexpected application icon' })
    }
  }
  function scan(dir: string, patterns: string[], required: string, library = false): void {
    const files = globSync(patterns, { cwd: dir })
    if (!files.includes(required)) throw new Error(`verify-brand: missing ${join(dir, required)}`)
    for (const file of files) {
      const path = join(dir, file)
      const source = readFileSync(path, 'utf8')
      violations.push(...inspectRendererAsset(relative(modules, path), source, library && basename(file) === 'client.js'))
    }
  }
  scan(web, ['**/*.{js,html,css,svg,webmanifest}'], 'index.html')
  for (const [name, entry] of clients) {
    scan(join(modules, name, 'lib'), ['client*.js', 'assets/**/*.{svg,css}'], entry, name === primitives)
  }
  return violations
}
