/** Inspect the browser assets shipped by the default Hua profile before the runtime is sealed. */
import { createHash } from 'node:crypto'
import { globSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, relative, resolve } from 'node:path'
import { brand } from '../../apps/desktop/src/brand.ts'
import type { BrandViolation } from './verify-brand.ts'

const root = resolve(import.meta.dirname, '../..')
const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@hua/hua-base']
const icons = {
  'apple-touch-icon.png': 'cdd588baf783d7146f292a807acf80b8247f51fd1818b086b9b6b5af0c5fa599',
  'icon-192.png': 'b894b19b331647bd51bbea4f2bca34f20a2e86f7f5cd94df1a521d4168f1a6dc',
  'icon-512.png': 'b084f145c647fcff3260efaa3fb80974063441341c2163285a455367bde9df99',
  'icon-maskable-512.png': '085c2f22b592a4c8a0fd38835677279e713805a2dbc8e28d7f1b6e1370bd761d',
} as const
const desktopIcons = {
  [brand.assets.icon]: '9a3a1254b2b1894899f07927b8ebb2bbaf732b495738dc37d08c2c16b3723914',
  [brand.assets.menu]: 'ad1e9aa31ac6fe9947ff1dd804a8bed6a9d65f73126c70354bc2afb1ab50e051',
  [brand.assets.menuRetina]: '08e1259fa72aea38ca5c1a5f26dbe90fc31b4dd720e0f9ed2abd880b22cc97d5',
  [brand.assets.tray]: 'e6400f603f35d6fa71b91f4e81aa0f3e80a99827635f95c41f1a35ba3736a9a1',
  'apps/desktop/installer/assets/brand-2x.png': '2ed6eb13d27bc4cbdf3b4ed2d3040b7feef3649063b23d386a385c73502cdb21',
  'apps/desktop/installer/assets/brand-dark-2x.png': '09f99101a7011e55de04cce4b08727cf0638b2246a097a92a57c86e1b4d9de8c',
  'apps/desktop/installer/assets/brand-dark.png': 'c39fb991375849198d4dcd0a59e7f95dc46c2f01edbe6704d4a01975f554f26c',
  'apps/desktop/installer/assets/brand.png': 'b9c05a6486ae5524033af5ff340c37a59bc93e86a0c231e1af7168f3fe12f802',
  'apps/desktop/installer/assets/uninstaller-sidebar.png': 'adedb113f7863cc986904bd6edd99e96d6dbd1abaf8210fd2ef332eb0e4467a7',
} as const
const primitives = '@deepseek-ai/dsh-client-ui-primitives'
const oldFlower = /tray-glyph|url\(#petal\)|M20 1c4\.2 3\.9/u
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
    const hit = oldFlower.exec(text) ?? upstreamCopy.exec(text) ?? (definitions ? null : upstreamIcon.exec(text))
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
  for (const [file, digest] of Object.entries(desktopIcons)) {
    if (createHash('sha256').update(readFileSync(join(root, file))).digest('hex') !== digest) {
      violations.push({ file, line: 1, text: 'Unexpected desktop artwork' })
    }
  }
  const web = join(modules, '@deepseek-ai/dsh-web-frontend/dist')
  for (const [icon, asset] of [['favicon.svg', brand.assets.mark], ['favicon-dark.svg', brand.assets.markDark]] as const) {
    const artwork = readFileSync(join(root, asset), 'utf8').replaceAll('\r\n', '\n')
    const welcome = icon.replace('favicon', 'welcome-brand')
    const banner = readFileSync(join(root, 'apps/desktop/renderer/assets', welcome), 'utf8').replaceAll('\r\n', '\n')
    const embedded = artwork.trim().replace('<svg ', '<svg width="40" height="40" ')
    if (!banner.includes(embedded)) {
      violations.push({ file: welcome, line: 1, text: 'Unexpected welcome mark' })
    }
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
      if (dir === join(modules, '@hua/ui-brand/lib') && file === required && !source.includes('favicon-dark.svg')) {
        violations.push({ file: path, line: 1, text: 'Missing dark Hua mark' })
      }
      violations.push(...inspectRendererAsset(relative(modules, path), source, library && basename(file) === 'client.js'))
    }
  }
  scan(web, ['**/*.{js,html,css,svg,webmanifest}'], 'index.html')
  for (const [name, entry] of clients) {
    scan(join(modules, name, 'lib'), ['client*.js', 'assets/**/*.{svg,css}'], entry, name === primitives)
  }
  return violations
}
