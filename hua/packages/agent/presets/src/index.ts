/** Hua's default Agent composition. */
import type { Context } from '@deepseek-ai/cordis'
import AgentPreset from '@deepseek-ai/dsh-agent-preset'
import { entryListProblem, type PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import Schema from '@deepseek-ai/schemastery'
import { copy } from './locale.ts'

export const name = 'hua-preset-general'
export const inject = ['loader', 'agentPresets']
export const presetId = 'hua-general'
export const personaVersion = 'hua-general/v1'
export const persona = '你是 Hua 创作助手。围绕用户目标直接回答，按需查看当前会话的画布，只修改用户明确要求的内容。图片生成可能收费，先核对审批请求并等待用户决定。只根据已记录的结果说明授权、提交和完成状态。不要绕过领域工具或擅自扩大授权。'

/** Owns the director declaration through Cordis plugin lifecycle. */
class DirectorPreset extends AgentPreset {}

type Plugins = PresetDefinition['plugins']
type PluginRow = Plugins[number]
interface Options {
  locale: keyof typeof copy
  plugins: Plugins
  directorAutonomy: 'read_only' | 'ask_every_time'
  directorPlugins: Plugins
}

export const Config = Schema.object({
  locale: Schema.union(['zh', 'en']).default('zh'),
  plugins: Schema.array(Schema.any()).required(),
  directorAutonomy: Schema.union(['read_only', 'ask_every_time']).default('ask_every_time'),
  directorPlugins: Schema.array(Schema.any()).required(),
})

const required = [
  '@hua/facts', '@hua/agent-wake',
  '@hua/tool-canvas', '@hua/tool-assets', '@hua/tool-documents', '@hua/tool-media', '@hua/tool-generate', '@hua/tool-flows',
]

function hasPlugin(rows: Plugins, name: string): boolean {
  for (const row of rows) {
    if (row.name === name) return true
    if (!(
      row.group === true
      || row.name === 'cordis:group'
      || row.name === '@deepseek-ai/cordis-plugin-group'
    ) || !Array.isArray(row.config)) continue
    if (hasPlugin(row.config as PluginRow[], name)) return true
  }
  return false
}

/** Compose the profile's enabled general tools, preserving group isolation and conditions.
 * @param options - Hua domain plugins and roster language.
 * @param standard - Effective standard preset plugin list from the same profile.
 * @returns A declaration owned by the Harness preset registry.
 * @throws If a required Hua domain plugin is missing or duplicated.
 */
export function definition(options: Options, standard: Plugins): PresetDefinition {
  const problem = entryListProblem(standard) ?? entryListProblem(options.plugins)
  if (problem) throw new Error(`${presetId}: ${problem}`)
  for (const module of required) {
    const rows = options.plugins.filter(row => row.name === module)
    if (rows.length !== 1 || rows[0]?.disabled) throw new Error(`${presetId} requires one enabled ${module}`)
  }
  const { name, description } = copy[options.locale]
  const general = standard.filter(row => !['persona', 'agent-instructions', 'time-context'].includes(row.id ?? ''))
  const domain = options.plugins
  if (hasPlugin(general, '@hua/skills') || hasPlugin(domain, '@hua/skills')) {
    throw new Error(`${presetId} cannot mount director skills`)
  }
  const ids = new Set<string>()
  for (const row of [...general, ...domain, { id: 'persona' }, { id: 'hua-domain' }]) {
    if (!row.id || ids.has(row.id)) throw new Error(`${presetId}: missing or conflicting plugin id ${row.id}`)
    ids.add(row.id)
  }
  return {
    id: presetId, name, description, order: 0,
    plugins: [
      { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: persona } },
      ...general,
      {
        id: 'hua-domain', name: 'cordis:group', group: true,
        isolate: { huaFacts: true },
        config: domain,
      },
    ],
  }
}

export const directorId = 'hua-director'
export const directorPersonaVersion = 'hua-director/v2'
export const directorPersona = '你是 hua 的 AIGC 导演。先确认用户要交付到哪一步，检查当前作品和依据，再说明下一步。沿用已有版本和稳定的 @ref，从第一个缺失或过期的产物开始，到用户要求的阶段就停止。每个阶段开始前，按当前目录用 skill 读取对应的导演指南。指南缺失、受限或加载失败时，停止该阶段并说明原因，不凭摘要或旧版正文继续。缺少关键素材、目标有歧义或用户改过依据时，先澄清。花费前等待策略放行。只依据工具回执报告已提交、已完成或失败，指出用户可以查看和修改的位置。'

const directorModules = [
  ...required, '@hua/skills', '@deepseek-ai/dsh-tool-skill',
  '@hua/tool-chains', '@hua/tool-compose', '@hua/tool-playbooks',
]

/** Compose the isolated director preset from its profile plugins.
 * @param plugins - Director-only composition from the Hua profile.
 * @param autonomy - Host limit on director actions.
 * @returns A declaration owned by the Harness preset registry.
 * @throws If a director dependency is missing, disabled or duplicated.
 */
export function directorDefinition(plugins: Plugins, autonomy: Options['directorAutonomy'] = 'ask_every_time'): PresetDefinition {
  const problem = entryListProblem(plugins)
  if (problem) throw new Error(`${directorId}: ${problem}`)
  for (const module of directorModules) {
    const rows = plugins.filter(row => row.name === module)
    if (rows.length !== 1 || rows[0]?.disabled) throw new Error(`${directorId} requires one enabled ${module}`)
  }
  const ids = new Set(['persona', 'hua-domain', 'director-tools'])
  for (const row of plugins) {
    if (!directorModules.includes(row.name) || row.group) throw new Error(`${directorId}: unexpected plugin ${row.name}`)
    if (!row.id || ids.has(row.id)) throw new Error(`${directorId}: missing or conflicting plugin id ${row.id}`)
    ids.add(row.id)
  }
  return {
    id: directorId, name: 'AIGC 导演', description: '按阶段规划并推进可编辑的 AI 创作流程。', order: 1,
    plugins: [
      { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: directorPersona } },
      {
        id: 'hua-domain', name: 'cordis:group', group: true,
        isolate: { huaFacts: true, huaDirectorTools: true },
        config: [
          { id: 'director-tools', name: '@hua/preset-general/director', config: { autonomy } },
          ...plugins.map(row => row.name === '@hua/skills' ? { ...row, inject: ['huaDirectorTools'] } : row),
        ],
      },
    ],
  }
}

/** Register one declaration with the same resolution base as the Host profile.
 * @param ctx - Host Loader context.
 * @param config - Domain rows from the Hua bundle.
 */
export async function apply(ctx: Context, config: Options): Promise<void> {
  const standard = [...ctx.loader.entries()].find(entry => entry.options.id === 'preset-standard' && !entry.disabled)
  const plugins = standard ? AgentPreset.Config(standard.options.config as PresetDefinition).plugins : []
  await ctx.plugin(AgentPreset, definition(config, plugins))
  await ctx.plugin(DirectorPreset, directorDefinition(config.directorPlugins, config.directorAutonomy))
}
