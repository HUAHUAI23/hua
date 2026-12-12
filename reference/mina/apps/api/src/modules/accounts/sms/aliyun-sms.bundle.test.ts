import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

for (const mode of ['bundle', 'compile', 'bytecode'] as const) {
  test(`Aliyun SDK sends SMS and verifies CAPTCHA after ${mode}`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mina-aliyun-'))
    try {
      const executable = mode !== 'bundle'
      const outfile = join(directory, executable ? 'sdk-check' : 'sdk-check.mjs')
      const result = await Bun.build({
        entrypoints: [join(import.meta.dir, '../../../test/fixtures/aliyun-sdk-bundle.ts')],
        target: 'bun', format: 'esm', minify: true, sourcemap: 'none', env: 'disable',
        bytecode: mode === 'bytecode',
        ...(executable ? { compile: { outfile, autoloadDotenv: false, autoloadBunfig: false, autoloadPackageJson: false, autoloadTsconfig: false } } : {}),
      })
      expect(result.success).toBe(true)
      if (!executable) await Bun.write(outfile, result.outputs[0]!)
      const child = Bun.spawn(executable ? [outfile] : [process.execPath, '--no-env-file', outfile], {
        cwd: directory, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', NODE_ENV: 'test' }, stdout: 'pipe', stderr: 'pipe',
        timeout: 15_000,
      })
      const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
      expect(code, stderr.slice(-2000)).toBe(0)
      expect(stdout).toContain('Aliyun SDK bundled transport verified.')
    } finally { await rm(directory, { recursive: true, force: true }) }
  }, 30_000)
}
