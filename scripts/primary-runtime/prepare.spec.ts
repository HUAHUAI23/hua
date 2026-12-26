import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { zipSync } from 'fflate'
import { expect, it, vi } from 'vitest'
import { downloadPrimaryRuntimeAsset, primaryRuntimePayloadDigest, prunePnpmForeignNativePackages, smokePrimaryRuntime, unpackPrimaryRuntimeWheel } from './prepare.ts'
import lock from './lock.json' with { type: 'json' }

it('covers every Desktop target with the shared interpreter lock', () => {
  expect(Object.keys(lock.targets).sort()).toEqual(['linux-arm64', 'linux-x64', 'mac-arm64', 'mac-x64', 'win-x64'])
})

const libraryWheel = Buffer.from('UEsDBAoAAAAAAASeLl0sYMPjDAAAAAwAAAAJAAAAc2FtcGxlLnB5c2FtcGxlID0gNDIKUEsBAh4DCgAAAAAABJ4uXSxgw+MMAAAADAAAAAkAAAAAAAAAAQAAAKSBAAAAAHNhbXBsZS5weVBLBQYAAAAAAQABADcAAAAzAAAAAAA=', 'base64')
const relocatedWheel = Buffer.from('UEsDBAoAAAAAAASeLl3x0Nj9FAAAABQAAAAeAAAAc2FtcGxlLTEuMC5kYXRhL3NjcmlwdHMvc2FtcGxlcmVxdWlyZXMgcmVsb2NhdGlvbgpQSwECHgMKAAAAAAAEni5d8dDY/RQAAAAUAAAAHgAAAAAAAAABAAAApIEAAAAAc2FtcGxlLTEuMC5kYXRhL3NjcmlwdHMvc2FtcGxlUEsFBgAAAAABAAEATAAAAFAAAAAAAA==', 'base64')
const externalLibraryWheel = Buffer.from('UEsDBBQAAAAAAAAAIVyBOE8OHAAAABwAAAAhAAAAc2FtcGxlLTEuMC5kYXRhL3B1cmVsaWIvc2FtcGxlLnB5cmVxdWlyZXMgbGlicmFyeSByZWxvY2F0aW9uClBLAQIUAxQAAAAAAAAAIVyBOE8OHAAAABwAAAAhAAAAAAAAAAAAAACAAQAAAABzYW1wbGUtMS4wLmRhdGEvcHVyZWxpYi9zYW1wbGUucHlQSwUGAAAAAAEAAQBPAAAAWwAAAAAA', 'base64')

it.each(Object.entries(lock.targets))('records every locked wheel distribution and version for %s', (_target, artifact) => {
  const normalize = (name: string): string => name.toLowerCase().replace(/[-_.]+/gu, '-')
  const distributions = [...artifact.wheels, ...lock.wheels].map(({ url }) => {
    const [name, version] = basename(new URL(url).pathname).split('-')
    return [normalize(name!), version] as const
  })
  const declared = Object.entries(lock.pythonPackages).map(([name, version]) => [normalize(name), version] as const)
  expect(new Set(distributions.map(([name]) => name)).size).toBe(distributions.length)
  expect(new Set(declared.map(([name]) => name)).size).toBe(declared.length)
  expect(Object.fromEntries(distributions)).toEqual(Object.fromEntries(declared))
})

it('keeps a target payload identity independent of other target archives', () => {
  const changed = structuredClone(lock)
  changed.targets['win-x64'].wheels[0]!.sha256 = 'a'.repeat(64)
  expect(primaryRuntimePayloadDigest('mac-arm64', changed, '11.7.0')).toBe(primaryRuntimePayloadDigest('mac-arm64', lock, '11.7.0'))
  expect(primaryRuntimePayloadDigest('win-x64', changed, '11.7.0')).not.toBe(primaryRuntimePayloadDigest('win-x64', lock, '11.7.0'))
})

it('invalidates payload identity for shared wheels, package versions and package-manager changes', () => {
  const wheel = structuredClone(lock), distribution = structuredClone(lock)
  wheel.wheels[0]!.sha256 = 'a'.repeat(64)
  distribution.pythonPackages['python-docx'] = '1.2.1'
  const original = primaryRuntimePayloadDigest('mac-arm64', lock, '11.7.0')
  expect(primaryRuntimePayloadDigest('mac-arm64', wheel, '11.7.0')).not.toBe(original)
  expect(primaryRuntimePayloadDigest('mac-arm64', distribution, '11.7.0')).not.toBe(original)
  expect(primaryRuntimePayloadDigest('mac-arm64', lock, '11.7.1')).not.toBe(original)
})

it('reports missing distribution metadata before trying to execute a stale native payload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-stale-runtime-'))
  try {
    await writeFile(join(root, 'runtime.json'), JSON.stringify({ desktopVersion: '1.0.0', platform: process.platform, arch: process.arch,
      components: { python: '3.12.14', numpy: '2.3.5', pandas: '3.0.1' } }))
    expect(() => { smokePrimaryRuntime(root) }).toThrow('missing Python distribution versions; prepare the payload')
  } finally { await rm(root, { recursive: true, force: true }) }
})

// Native Windows payloads require python.exe rather than POSIX interpreter aliases.
it.skipIf(process.platform === 'win32')('rejects expanded interpreter aliases in the native payload smoke', async () => {
  const root = await mkdtemp(join(tmpdir(), 'primary-expanded-aliases-'))
  try {
    await writeFile(join(root, 'runtime.json'), JSON.stringify({ desktopVersion: '1', platform: process.platform, arch: process.arch,
      python: '3.12.14', pythonPackages: { numpy: '2.3.5' } }))
    await mkdir(join(root, 'dependencies/python/bin'), { recursive: true })
    for (const name of ['python', 'python3', 'python3.12']) await writeFile(join(root, 'dependencies/python/bin', name), 'interpreter')
    expect(() => { smokePrimaryRuntime(root) }).toThrow('Python commands must be relative aliases')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('extracts a hash-verified cached library without a Python installer or network request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-wheel-'))
  try {
    const hash = createHash('sha256').update(libraryWheel).digest('hex')
    const archive = join(root, hash)
    await writeFile(archive, libraryWheel)
    const original = await stat(archive)
    expect(await downloadPrimaryRuntimeAsset('https://unused.invalid/library.whl', hash, root)).toBe(archive)
    const reused = await stat(archive)
    expect(reused.ino).toBe(original.ino)
    expect(reused.mtimeMs).toBe(original.mtimeMs)
    await unpackPrimaryRuntimeWheel(archive, join(root, 'site-packages'))
    expect(await readFile(join(root, 'site-packages/sample.py'), 'utf8')).toBe('sample = 42\n')
    await writeFile(archive, 'corrupt archive')
    await expect(downloadPrimaryRuntimeAsset('https://unused.invalid/library.whl', hash, root)).rejects.toThrow('checksum mismatch')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

async function withStubbedFetch(responses: readonly (number | Error)[], body: (run: {
  download: () => Promise<string>
  requests: () => number
  cache: string
}) => Promise<void>): Promise<void> {
  const cache = await mkdtemp(join(tmpdir(), 'desktop-download-retry-'))
  const request = vi.fn<typeof fetch>()
  for (const [index, response] of responses.entries()) {
    request.mockImplementationOnce(async () => {
      if (response instanceof Error) throw response
      return new Response(response === 200 ? 'asset' : `failure ${String(index)}`, { status: response })
    })
  }
  vi.stubGlobal('fetch', request)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers()
  try {
    const hash = createHash('sha256').update('asset').digest('hex')
    await body({
      download: () => downloadPrimaryRuntimeAsset('https://unused.invalid/asset', hash, cache),
      requests: () => request.mock.calls.length,
      cache,
    })
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await rm(cache, { recursive: true, force: true })
  }
}

it.each<[string, number | Error]>([
  ['HTTP 503', 503], ['HTTP 429', 429], ['a network error', new TypeError('fetch failed')],
])('retries after %s and keeps the verified download', async (_name, failure) => {
  await withStubbedFetch([failure, 200], async ({ download, requests }) => {
    const result = download()
    await vi.runAllTimersAsync()
    expect(await readFile(await result, 'utf8')).toBe('asset')
    expect(requests()).toBe(2)
  })
})

it('gives up after four requests while the server keeps answering 503', async () => {
  await withStubbedFetch([503, 503, 503, 503], async ({ download, requests, cache }) => {
    const rejected = expect(download()).rejects.toThrow('primary runtime download: 503 https://unused.invalid/asset')
    await vi.runAllTimersAsync()
    await rejected
    expect(requests()).toBe(4)
    expect(await readdir(cache)).toEqual([])
  })
})

it('fails on 404 without retrying', async () => {
  await withStubbedFetch([404], async ({ download, requests }) => {
    await expect(download()).rejects.toThrow('primary runtime download: 404')
    expect(requests()).toBe(1)
  })
})

it('fails on a digest mismatch without retrying', async () => {
  await withStubbedFetch([200], async ({ requests, cache }) => {
    await expect(downloadPrimaryRuntimeAsset('https://unused.invalid/asset', 'a'.repeat(64), cache)).rejects.toThrow('checksum mismatch')
    expect(requests()).toBe(1)
  })
})

const mirrored = ['https://unused.invalid/asset', 'https://mirror.invalid/asset'] as const

it('downloads from the mirror when the first address fails', async () => {
  await withStubbedFetch([404, 200], async ({ requests, cache }) => {
    const hash = createHash('sha256').update('asset').digest('hex')
    expect(await readFile(await downloadPrimaryRuntimeAsset(mirrored, hash, cache), 'utf8')).toBe('asset')
    expect(requests()).toBe(2)
  })
})

it('rejects mirror content that does not match the locked digest', async () => {
  await withStubbedFetch([404, 200], async ({ cache }) => {
    await expect(downloadPrimaryRuntimeAsset(mirrored, 'a'.repeat(64), cache))
      .rejects.toThrow(`checksum mismatch for ${mirrored[1]}`)
    expect(await readdir(cache)).toEqual([])
  })
})

it('reports every address when all of them fail', async () => {
  await withStubbedFetch([404, 403], async ({ cache }) => {
    await expect(downloadPrimaryRuntimeAsset(mirrored, 'a'.repeat(64), cache))
      .rejects.toThrow(`404 ${mirrored[0]}; primary runtime download: 403 ${mirrored[1]}`)
  })
})

it('fully extracts a large deflate-compressed wheel entry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-large-wheel-'))
  try {
    const expected = Buffer.alloc(1024 * 1024)
    // Seeded xorshift bytes keep the compressed entry larger than the stream buffers.
    let state = 26
    for (let index = 0; index < expected.length; index++) {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      expected[index] = state & 255
    }
    const archive = join(root, 'large.whl')
    await writeFile(archive, zipSync({ 'large.bin': expected }, { level: 6 }))
    await unpackPrimaryRuntimeWheel(archive, root)
    // Native byte equality avoids a per-byte matcher traversal for this 1 MiB expected output.
    expect((await readFile(join(root, 'large.bin'))).equals(expected)).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('retains auxiliary wheel scripts without generating command wrappers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-wheel-'))
  try {
    const archive = join(root, 'relocated.whl')
    await writeFile(archive, relocatedWheel)
    await unpackPrimaryRuntimeWheel(archive, join(root, 'site-packages'))
    expect(await readFile(join(root, 'site-packages/sample-1.0.data/scripts/sample'), 'utf8')).toBe('requires relocation\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects library files requiring an unsupported installation scheme', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-wheel-'))
  try {
    const archive = join(root, 'relocated.whl')
    await writeFile(archive, externalLibraryWheel)
    await expect(unpackPrimaryRuntimeWheel(archive, join(root, 'site-packages'))).rejects.toThrow('unsupported installation paths')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('gives Python-only payloads a distinct identity', () => {
  expect(primaryRuntimePayloadDigest('linux-x64', lock, undefined)).not.toBe(primaryRuntimePayloadDigest('linux-x64', lock, '11.7.0'))
})

it('keeps carrier pnpm versions aligned with the shared payload build', () => {
  const root = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    packageManager: string
    devDependencies: { pnpm: string }
  }
  const desktop = JSON.parse(readFileSync(new URL('../../apps/desktop/package.json', import.meta.url), 'utf8')) as {
    devDependencies: { pnpm: string }
  }
  expect(desktop.devDependencies.pnpm).toBe(root.devDependencies.pnpm)
  expect(root.packageManager).toBe(`pnpm@${root.devDependencies.pnpm}`)
})

it.each([
  ['darwin', 'arm64', ['reflink', 'reflink-darwin-arm64'], ['.bin', '@reflink', 'any-cpu', 'not-windows', 'semver']],
  ['darwin', 'x64', ['reflink', 'reflink-darwin-x64'], ['.bin', '@reflink', 'any-cpu', 'not-windows', 'semver']],
  ['win32', 'x64', ['reflink', 'reflink-win32-x64-msvc'], ['.bin', '@reflink', 'any-cpu', 'not-darwin', 'semver']],
] as const)('keeps only pnpm-bundled packages that %s/%s admits', async (platform, arch, reflink, top) => {
  const root = await mkdtemp(join(tmpdir(), 'primary-pnpm-natives-'))
  try {
    const modules = join(root, 'dist', 'node_modules')
    const packages: Record<string, { os?: string[]; cpu?: string[] }> = {
      'semver': {}, '@reflink/reflink': {}, 'any-cpu': { cpu: ['any'] },
      '@reflink/reflink-darwin-arm64': { os: ['darwin'], cpu: ['arm64'] },
      '@reflink/reflink-darwin-x64': { os: ['darwin'], cpu: ['x64'] },
      '@reflink/reflink-win32-x64-msvc': { os: ['win32'], cpu: ['x64'] },
      'not-windows': { os: ['!win32'] },
      'not-darwin': { os: ['!darwin'] },
      'contradictory': { os: ['darwin', 'win32', '!darwin', '!win32'] },
    }
    for (const [name, fields] of Object.entries(packages)) {
      await mkdir(join(modules, name), { recursive: true })
      await writeFile(join(modules, name, 'package.json'), JSON.stringify({ name, ...fields }))
    }
    await mkdir(join(modules, '.bin'))
    await writeFile(join(modules, '.modules.yaml'), '')
    prunePnpmForeignNativePackages(root, platform, arch)
    expect((await readdir(modules)).filter(name => name !== '.modules.yaml').sort()).toEqual(top)
    expect((await readdir(join(modules, '@reflink'))).sort()).toEqual(reflink)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('names the bundled manifest whose platform field is invalid', async () => {
  const root = await mkdtemp(join(tmpdir(), 'primary-pnpm-invalid-'))
  try {
    await mkdir(join(root, 'dist', 'node_modules', 'invalid'), { recursive: true })
    await writeFile(join(root, 'dist', 'node_modules', 'invalid', 'package.json'), JSON.stringify({ os: 'darwin' }))
    expect(() => { prunePnpmForeignNativePackages(root, 'darwin', 'arm64') }).toThrow(/invalid.package\.json: npm platform constraints must be arrays of strings/u)
  } finally { await rm(root, { recursive: true, force: true }) }
})
