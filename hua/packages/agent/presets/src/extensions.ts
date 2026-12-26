/** 用户安装的技能沿用底座发现规则。开关只移动说明文件，不递归删除附件。 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { link, lstat, mkdir, realpath, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-working-directory'
import { changeServer, installServer } from './servers.ts'
import type { InstalledSkill, McpInstall } from './types.ts'
import { canonicalizeWatchPath, resolveAgentsHome, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

/** @returns 用户安装到 Hua 数据目录的技能路径。 */
export function huaSkillsDirectory(): string {
  return resolve(process.env.HUA_HOME ?? resolve(homedir(), '.hua'), 'skills')
}

function projectRoot(cwd: string): string {
  for (let dir = cwd; dirname(dir) !== dir; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
  }
  return cwd
}

async function roots(ctx: Context) {
  const paths = new Map<string, InstalledSkill['source']>([
    [join(resolveAgentsHome(), 'skills'), 'user'],
    [join(resolveDshHome(), 'skills'), 'hua'],
    [huaSkillsDirectory(), 'hua'],
  ])
  for (const agent of ctx.agents.list()) {
    if (ctx.workingDirectory.environment(agent.session)) continue
    const root = projectRoot(ctx.workingDirectory.get(agent.session))
    for (const dir of ['.agents', '.dsh']) paths.set(join(root, dir, 'skills'), 'project')
  }
  // 底座返回 realpath，父目录可能经系统别名访问（如 macOS 的 /var）。
  const canonical = new Map<string, InstalledSkill['source']>()
  for (const [path, source] of paths) {
    canonical.set(join(await canonicalizeWatchPath(dirname(path)), basename(path)), source)
  }
  return [...canonical].flatMap(([root, source]) => [
    { root, source, enabled: true, target: root + '.hua-disabled' },
    { root: root + '.hua-disabled', source, enabled: false, target: root },
  ])
}

async function inventory(ctx: Context) {
  const directories = await roots(ctx)
  const scope = new Context()
  const lifetime = new AbortController()
  const reader = new FileSystemSkillProvider(scope, { signal: lifetime.signal, invalidate() {} }, {
    includeDefaultRoots: false, watch: false, customSkillDirs: directories.map(dir => dir.root),
  })
  try {
    const candidates = await reader.list({})
    if (!Array.isArray(candidates)) throw new Error('Skill directory unavailable')
    const rows = []
    for (const { name, path } of candidates) {
      if (!path) continue
      const dir = directories.find(item => path.startsWith(item.root + sep))
      if (!dir) continue
      const file = relative(dir.root, path)
      const parts = file.split(sep)
      if (parts[0] === '.system' || parts.length > 2 || (parts.length === 2 && parts[1] !== 'SKILL.md')) continue
      const stat = await lstat(path)
      if (!stat.isFile()) continue
      const id = createHash('sha256').update(JSON.stringify([path, name, stat.ino, stat.mtimeMs])).digest('hex')
      const row: InstalledSkill = { id, name, source: dir.source, enabled: dir.enabled }
      rows.push({ row, path, target: join(dir.target, file) })
    }
    return rows
  } finally {
    lifetime.abort()
    await reader.dispose()
    await scope.fiber.dispose()
  }
}

/** 由用户授权安装和管理本地可执行指导文件。 */
export class ExtensionSettings extends TypertRemoteService {
  private readonly host: Context
  private pending = false

  constructor(ctx: Context) {
    super(ctx, 'huaExtensions')
    this.host = ctx
  }

  /** @param input - 用户确认的服务及密钥。 */
  @Remote
  installServer(input: McpInstall): Promise<void> {
    return installServer(this.host, input)
  }

  /** @param name - 服务名。 @param action - 启用、停用或删除。 */
  @Remote
  changeServer(name: string, action: 'enable' | 'disable' | 'remove'): Promise<void> {
    return changeServer(this.host, name, action)
  }

  /** @returns 已安装技能及其开关状态。 */
  @Remote
  async listSkills(): Promise<InstalledSkill[]> {
    return (await inventory(this.host)).map(item => item.row)
  }

  /** 在 Hua 目录独占新建一份 Markdown 技能，拒绝覆盖。
   * @param name - 小写短横线名称。
   * @param description - 目录摘要。
   * @param instructions - 用户确认过的说明。
   */
  @Remote
  async installSkill(name: string, description: string, instructions: string): Promise<void> {
    if (!isSkillName(name) || !description.trim() || !instructions.trim()) throw new Error('Invalid skill')
    const root = huaSkillsDirectory()
    await mkdir(root, { recursive: true })
    const body = `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n${instructions.trim()}\n`
    await writeFile(join(root, name + '.md'), body, { flag: 'wx' })
  }

  /** 仅处理重新扫描后仍匹配的文件，停用后在同级目录保留原文。
   * @param id - 列表条目标识。
   * @param action - 启用、停用或删除说明。
   */
  @Remote
  async changeSkill(id: string, action: 'enable' | 'disable' | 'remove'): Promise<void> {
    if (this.pending) throw new Error('Skill change in progress')
    this.pending = true
    try {
      const item = (await inventory(this.host)).find(entry => entry.row.id === id)
      if (!item) throw new Error('Skill changed')
      if (action !== 'remove') {
        if (item.row.enabled === (action === 'enable')) return
        const parent = dirname(item.target)
        await mkdir(parent, { recursive: true })
        if (await realpath(parent) !== parent) throw new Error('Linked skill destination')
        // link 以独占方式创建目标，冲突时保留两个文件各自的内容。
        await link(item.path, item.target)
      }
      await unlink(item.path)
    } finally {
      this.pending = false
    }
  }
}
