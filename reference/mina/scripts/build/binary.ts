import { cp, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'

const root = resolve(import.meta.dir, '../..')
process.chdir(root)
const manifest = await Bun.file(join(root, 'package.json')).json()
const requiredVersion = manifest.packageManager.replace('bun@', '')
if (Bun.version !== requiredVersion) throw new Error(`Build with Bun ${requiredVersion}; found ${Bun.version}.`)
if (process.env.MINA_BUILD_BYTECODE && !['true', 'false'].includes(process.env.MINA_BUILD_BYTECODE)) {
  throw new Error('MINA_BUILD_BYTECODE must be true or false.')
}

const { values } = parseArgs({ args: Bun.argv.slice(2), options: {
  target: { type: 'string' }, outdir: { type: 'string', default: 'dist' },
  bytecode: { type: 'boolean', default: process.env.MINA_BUILD_BYTECODE === 'true' },
} })
const targets = ['bun-linux-x64', 'bun-linux-arm64', 'bun-darwin-x64', 'bun-darwin-arm64'] as const
type Target = typeof targets[number]
const target = values.target ?? `bun-${process.platform}-${process.arch}`
if (!targets.includes(target as Target)) throw new Error(`Unsupported target: ${target}. Choose ${targets.join(', ')}.`)

const output = resolve(values.outdir!)
await mkdir(output, { recursive: true })
const staging = await mkdtemp(join(output, '.binary-'))
const assets = join(staging, 'mina-assets')
const web = join(assets, 'web')
const textExtensions = new Set(['.css', '.html', '.js', '.json', '.svg', '.txt'])
// '.xlsx': files people download to fill in, such as the membership import template.
const allowedExtensions = new Set([...textExtensions, '.ico', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.woff', '.woff2', '.ttf', '.wasm', '.webmanifest', '.mp4', '.webm', '.xlsx'])
let assetCount = 0
let rawBytes = 0
let encodedBytes = 0

async function inspectAndCompress(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink()) {
      throw new Error(`Forbidden embedded asset: ${path}`)
    }
    if (entry.isDirectory()) { await inspectAndCompress(path); continue }
    if (!entry.isFile() || !allowedExtensions.has(extname(entry.name))) throw new Error(`Unexpected web asset: ${path}`)
    const bytes = new Uint8Array(await Bun.file(path).arrayBuffer())
    if (textExtensions.has(extname(entry.name)) && /[#@]\s*sourceMappingURL\s*=/.test(new TextDecoder().decode(bytes))) {
      throw new Error(`Source map reference in ${path}`)
    }
    assetCount++
    rawBytes += bytes.byteLength
    if (!textExtensions.has(extname(entry.name)) || bytes.byteLength < 1024) continue
    const br = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } })
    const gz = gzipSync(bytes, { level: 9 })
    await Bun.write(`${path}.br`, br)
    await Bun.write(`${path}.gz`, gz)
    encodedBytes += br.byteLength + gz.byteLength
  }
}

try {
  await cp(join(root, 'apps/web/dist'), web, { recursive: true })
  if (!(await Bun.file(join(web, 'index.html')).exists())) throw new Error('Run bun run build before compiling.')
  await inspectAndCompress(web)
  await mkdir(join(assets, 'scalar'), { recursive: true })
  await cp(join(root, 'apps/api/vendor/scalar/standalone.js'), join(assets, 'scalar/standalone.js'))
  await mkdir(join(assets, 'db'), { recursive: true })
  await cp(join(root, 'apps/api/src/db/knowledge-invariants.sql'), join(assets, 'db/knowledge-invariants.sql'))

  const outfile = join(output, 'mina-server')
  const result = await Bun.build({
    entrypoints: [join(root, 'scripts/docker/main.ts')],
    target: 'bun', format: 'esm', minify: true, sourcemap: 'none',
    bytecode: values.bytecode,
    env: 'disable',
    compile: {
      target: target as Target, outfile, assets: [assets],
      autoloadDotenv: false, autoloadBunfig: false, autoloadPackageJson: false, autoloadTsconfig: false,
    },
  })
  if (!result.success) throw new AggregateError(result.logs, 'Binary compilation failed')
  console.log(JSON.stringify({ binary: basename(outfile), bun: Bun.version, target, bytecode: values.bytecode,
    bytes: (await stat(outfile)).size, webFiles: assetCount, webBytes: rawBytes, compressedBytes: encodedBytes }, null, 2))
} finally {
  await rm(staging, { recursive: true, force: true })
}
