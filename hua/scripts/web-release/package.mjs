/** 在目标机上完成 build:artifacts 后组装浏览器版。构建机只需加载 tsx 的 ESM 钩子。 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { prepareFfmpeg } from '../../../apps/desktop/scripts/prepare-ffmpeg.ts'
import { downloadNodeRuntime, prunePnpmForeignNativePackages } from '../../../scripts/primary-runtime/prepare.ts'
import { stageRuntime } from './runtime.mjs'

const [version, output, downloads] = process.argv.slice(2)
const { arch, platform } = process
const target = `${platform === 'darwin' ? 'mac' : platform}-${arch}`
if (!/^(linux|mac)-(x64|arm64)$/.test(target) || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?$/.test(version) || version.length > 64 || !downloads) {
  throw new Error('请在目标机器上指定版本号、产物目录和下载缓存目录')
}
const cache = resolve(downloads)
mkdirSync(output, { recursive: true })
const root = mkdtempSync(join(resolve(output), '.web-'))
const filename = `hua-web-${version}-${target}.tar.gz`
try {
  await downloadNodeRuntime(target, root, cache)
  await prepareFfmpeg({
    arch, platform, output: join(root, 'ffmpeg'), cache,
    ...(platform === 'darwin' ? { minimumMacOS: '13.0' } : {}),
  })
  copyFileSync(join(import.meta.dirname, '../../../LICENSE'), join(root, 'LICENSE-hua'))
  stageRuntime(root)
  prunePnpmForeignNativePackages(join(root, 'node_modules/pnpm'), platform, arch)
  for (const file of ['hua-web', 'manage.mjs', 'autostart.mjs', 'upgrade.mjs']) {
    copyFileSync(join(import.meta.dirname, file), join(root, file))
  }
  chmodSync(join(root, 'hua-web'), 0o755)
  writeFileSync(join(root, 'version'), version + '\n')
  const installer = 'install-hua-web.sh'
  writeFileSync(join(output, installer), readFileSync(join(import.meta.dirname, installer), 'utf8').replace('@VERSION@', version))
  const archive = join(output, filename)
  execFileSync('tar', ['-czf', archive, '-C', root, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(archive)) hash.update(chunk)
  writeFileSync(archive + '.sha256', `${hash.digest('hex')}  ${filename}\n`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
