/** 从冻结安装中提取 dsh 的生产依赖，保留每个依赖实际解析到的版本和相对链接。 */
import { cpSync, existsSync, globSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'

const repository = resolve(import.meta.dirname, '../../..')
const cli = join(repository, 'apps/cli')

/**
 * @param {string} root 新建的发行目录。
 */
export function stageRuntime(root) {
  const copies = new Map()
  const modules = join(root, 'node_modules')
  function stage(source) {
    if (copies.has(source)) return copies.get(source)
    const file = join(source, 'package.json')
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    const local = !source.includes('/node_modules/')
    const target = local ? join(modules, manifest.name) : join(root, 'deps', String(copies.size))
    copies.set(source, target)
    if (local) {
      if (!manifest.files) throw new Error(`缺少运行文件清单 ${manifest.name}`)
      const files = globSync(['package.json', 'LICENSE*', ...manifest.files], { cwd: source })
      for (const item of files) {
        if (item === 'src' || item.endsWith('.map') || item.endsWith('.d.ts')) continue
        cpSync(join(source, item), join(target, item), { recursive: true, verbatimSymlinks: true })
      }
    } else {
      cpSync(source, target, { recursive: true, verbatimSymlinks: true })
    }

    const required = { ...manifest.dependencies }
    // 这两个 profile 包在通用 CLI 中是开发依赖，pnpm 是可选 peer。
    if (source === cli) {
      for (const name of ['@hua/hua-web', '@hua/hua-base', 'pnpm']) {
        required[name] = JSON.parse(readFileSync(join(name === 'pnpm' ? repository : cli, 'node_modules', name, 'package.json'), 'utf8')).version
      }
      manifest.dependencies = required
      delete manifest.devDependencies
      writeFileSync(join(target, 'package.json'), JSON.stringify(manifest))
    }
    const resolver = createRequire(file)
    for (const name of Object.keys({ ...required, ...manifest.optionalDependencies, ...manifest.peerDependencies })) {
      const link = join(target, 'node_modules', name)
      if (existsSync(link)) continue
      const dependency = resolver.resolve.paths(name)?.map(dir => join(dir, name))
        .find(dir => dir.startsWith(repository + '/') && existsSync(join(dir, 'package.json')))
      if (!dependency) {
        if (name in required && !(name in (manifest.optionalDependencies ?? {}))) {
          throw new Error(`${manifest.name} 缺少生产依赖 ${name}`)
        }
        continue
      }
      const destination = stage(realpathSync(dependency))
      if (destination === join(modules, name)) continue
      mkdirSync(dirname(link), { recursive: true })
      symlinkSync(relative(dirname(link), destination), link)
    }
    return target
  }
  stage(cli)
  // 原生加载器会从自己的目录查找可选平台包，保留 pnpm 提升过的生产依赖。
  for (const [source, target] of copies) {
    const { name } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
    const hoisted = join(repository, 'node_modules/.pnpm/node_modules', name)
    const direct = join(repository, 'node_modules', name)
    const link = join(modules, name)
    if (!existsSync(link) && ([hoisted, direct].some(file => existsSync(file) && realpathSync(file) === source))) {
      mkdirSync(dirname(link), { recursive: true })
      symlinkSync(relative(dirname(link), target), link)
    }
  }
}
