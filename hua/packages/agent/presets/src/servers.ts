/** MCP 配置写入底座的实时设置，密钥只交给系统凭据提供器。 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type { McpInstall } from './types.ts'

const namespace = 'mcp-manager'
const validName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

function current(ctx: Context, name: string) {
  if (!validName.test(name) || name.length > 32 || Object.hasOwn(Object.prototype, name)) throw new Error('Invalid MCP server name')
  const settings = ctx.settings.describe({ redactSecrets: true }).find(item => item.ns === namespace)
  if (!settings) throw new Error('MCP settings unavailable')
  return settings
}

function prefix(name: string) {
  return 'HUA_MCP_' + name.replaceAll('-', '_') + '_'
}

/** @param ctx - Host 服务。 @param input - 用户确认的安装参数。 */
export async function installServer(ctx: Context, input: McpInstall): Promise<void> {
  const { name, transport, endpoint, args, variable, secret } = input
  const { revision } = current(ctx, name)
  if (ctx.mcpManager.list().some(item => item.name === name)) throw new Error('Duplicate MCP server')
  if (!endpoint.trim() || [endpoint, ...args].some(part =>
    part.includes('${credential:') || (secret !== '' && part.includes(secret)) || /--(?:token|api[-_]?key|password|secret)\b/iu.test(part))) {
    throw new Error('Use the secret field')
  }
  const local = transport === 'stdio'
  if (!local) {
    const url = new URL(endpoint)
    if (url.username || url.password || url.search || url.hash || !/^https?:$/u.test(url.protocol)) throw new Error('Invalid MCP URL')
  } else if (secret && !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(variable)) {
    throw new Error('Invalid environment variable')
  }
  const ref = credentialRef(prefix(name) + randomUUID().replaceAll('-', ''))
  const template = '${credential:' + ref + '}'
  const entry = local
    ? { transport, command: endpoint, args, env: secret ? { [variable]: template } : {} }
    : { transport, url: endpoint, headers: secret ? { Authorization: 'Bearer ' + template } : {} }
  if (secret) await ctx.credentials.set(ref, secret)
  try {
    await ctx.settings.update(namespace, { servers: { [name]: entry } }, revision)
  } catch (error) {
    if (secret) await ctx.credentials.unset(ref)
    throw error
  }
}

/** @param ctx - Host 服务。 @param name - 服务名称。 @param action - 启停或移除。 */
export async function changeServer(ctx: Context, name: string, action: 'enable' | 'disable' | 'remove'): Promise<void> {
  const { revision, user, base } = current(ctx, name)
  const servers = ctx.mcpManager.config.servers.get()
  const entry = servers[name]
  if (!entry || !Object.hasOwn(servers, name)) throw new Error('Unknown server')
  if (action !== 'remove') {
    await ctx.settings.update(namespace, { servers: { [name]: { enabled: action === 'enable' } } }, revision)
    return
  }
  const includes = (layer: unknown) => typeof layer === 'object' && layer !== null && 'servers' in layer
    && typeof layer.servers === 'object' && layer.servers !== null && Object.hasOwn(layer.servers, name)
  if (!includes(user) || includes(base)) throw new Error('Cannot remove inherited server')
  const fields = [...Object.values(entry.headers), ...Object.values(entry.env)]
  await ctx.settings.mutate(namespace, [{ op: 'unset', path: ['servers', name] }], revision)
  for (const field of fields) {
    const ref = /^(?:Bearer )?\$\{credential:(\w+)\}$/u.exec(field)?.[1]
    if (ref?.startsWith(prefix(name)) && /^[0-9a-f]{32}$/u.test(ref.slice(prefix(name).length))
      && !JSON.stringify(ctx.mcpManager.config.servers.get()).includes(ref)) {
      await ctx.credentials.unset(credentialRef(ref))
    }
  }
}
