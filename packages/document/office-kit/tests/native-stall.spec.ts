/** Exercise the installed Kit's real worker, native launch, abort, and profile cleanup. */
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, vi } from 'vitest'
import OfficeKit, { type OfficeSourceKey } from '../src/index.ts'
import { resolveKitModule } from '../src/locate.ts'

vi.mock('../src/locate.ts', () => ({ resolveKitModule: vi.fn() }))

it.skipIf(process.platform === 'win32').each([
  { scenario: 'silent work', launches: 1, succeeds: true },
  { scenario: 'recovery', launches: 2, succeeds: true },
  { scenario: 'repeated stalls', launches: 2, succeeds: false },
])(
  'reaps groups and removes distinct profiles after $scenario', async ({ launches, succeeds }) => {
    const root = await mkdtemp(join(tmpdir(), 'office-stall-'))
    const ctx = new Context()
    const warn = vi.fn()
    ctx.logger.warn = warn
    try {
      const target = process.platform === 'linux' ? `linux-${process.arch}-glibc` : `darwin-${process.arch}`
      const manifest = join(root, 'package.json')
      await writeFile(manifest, JSON.stringify({ name: `@deepseek-ai/libreoffice-kit-${target}`, version: '0.2.4' }))
      await writeFile(join(root, 'prebuilds.json'), JSON.stringify({
        schemaVersion: 1, status: 'built', version: '0.2.4', platform: target,
        engine: { kind: 'native', programDirectory: 'program', executable: 'helper' },
      }))
      await writeFile(join(root, 'helper'), `#!/bin/sh
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output-path) out=$2 ;;
    --program-directory) program=$2 ;;
  esac
  shift
done
cat >/dev/null
log="$program/attempts"
echo "$$ $HOME" >> "$log"
if [ "${launches}" = 1 ]; then
  "${process.execPath}" -e 'const end = Date.now() + 2600; while (Date.now() < end) {}' || exit 1
  cp "$program/source.xlsx" "$out"
  echo '{"ok":true}'
  exit 0
fi
echo "attempt $(wc -l < "$log" | tr -d ' ')" >&2
if [ "${succeeds}" = true ] && [ -f "$program/started" ]; then
  cp "$program/source.xlsx" "$out"
  echo '{"ok":true}'
  exit 0
fi
touch "$program/started"
sleep 12 &
wait
`, { mode: 0o700 })
      const program = join(root, 'program')
      const bytes = await readFile(new URL('../../../../scripts/fixtures/office-render/color-blocks.xlsx', import.meta.url))
      await mkdir(program)
      await writeFile(join(program, 'source.xlsx'), bytes)
      vi.mocked(resolveKitModule).mockReturnValue({
        kind: 'available', entry: import.meta.resolve('@deepseek-ai/libreoffice-kit'), resolveEnginePackage: () => manifest,
      })
      await ctx.plugin(OfficeKit, { timeoutMs: 4000, fontDirectories: [], outputDirectory: join(root, 'outputs') })
      const result = ctx.officeKit.recalculate({
        extension: 'xlsx', format: 'xlsx', output: { owner: 'test', name: 'result.xlsx' },
        source: { key: brandString<OfficeSourceKey>('test'), bytes: bytes.length, version: '1',
          async read() { return { bytes, version: '1' } } },
      })
      if (succeeds) expect(await readFile((await result).path)).toEqual(bytes)
      else {
        const error: unknown = await result.catch((cause: unknown) => cause)
        expect(error).toMatchObject({ code: 'timeout' })
        expect(error).toHaveProperty('cause.errors.length', 2)
        const report = inspect(error, { depth: 8 })
        for (const attempt of [1, 2]) expect(report).toContain(`attempt ${attempt}`)
        expect(report).toMatch(/groupCpu=\d+:\S+->\d+:\d+/u)
        expect(report).toMatch(/alive=true closed=false elapsedMs=\d+/u)
      }
      expect(warn).toHaveBeenCalledTimes(launches - 1)
      if (launches === 2) {
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^LibreOffice stalled, retrying once .*groupCpu=.*attempt 1.*$/u))
      }
      const attempts = (await readFile(join(program, 'attempts'), 'utf8')).trim().split('\n')
      expect(attempts).toHaveLength(launches)
      const profiles = new Set<string>()
      for (const entry of attempts) {
        const pid = Number(entry.split(' ')[0])
        const profile = entry.slice(entry.indexOf(' ') + 1)
        profiles.add(profile)
        await expect(access(profile)).rejects.toMatchObject({ code: 'ENOENT' })
        await vi.waitFor(() => { expect(() => process.kill(-pid, 0)).toThrow(/ESRCH/u) })
      }
      expect(profiles.size).toBe(launches)
    } finally {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  }, 20_000,
)
