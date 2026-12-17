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

type Plugins = PresetDefinition['plugins']
interface Options {
  locale: keyof typeof copy
  sessionBudget: { USD: number; CNY: number }
  plugins: Plugins
}

export const Config = Schema.object({
  locale: Schema.union(['zh', 'en']).default('zh'),
  sessionBudget: Schema.object({
    USD: Schema.number().min(0).required(),
    CNY: Schema.number().min(0).required(),
  }).required(),
  plugins: Schema.array(Schema.any()).required(),
})

const spend = '@hua/preset-general/spend'
const agentKit = '@hua/agent-kit'
const required = [
  spend, agentKit, '@hua/facts', '@hua/agent-wake',
  '@hua/tool-canvas', '@hua/tool-assets', '@hua/tool-documents', '@hua/tool-media', '@hua/tool-generate',
]

/** Compose the profile's enabled general tools, preserving group isolation and conditions.
 * @param options - Hua domain plugins and roster language.
 * @param standard - Effective standard preset plugin list from the same profile.
 * @returns A declaration owned by the Harness preset registry.
 * @throws If the spend provider or agent-kit overrides the group's huaSpendPolicy scope.
 */
export function definition(options: Options, standard: Plugins): PresetDefinition {
  const problem = entryListProblem(standard) ?? entryListProblem(options.plugins)
  if (problem) throw new Error(`${presetId}: ${problem}`)
  for (const module of required) {
    const rows = options.plugins.filter(row => row.name === module)
    if (rows.length !== 1 || rows[0]?.disabled) throw new Error(`${presetId} requires one enabled ${module}`)
    if ((module === spend || module === agentKit) && rows[0]?.isolate?.huaSpendPolicy !== undefined) {
      throw new Error(`${presetId}: ${module} must inherit huaSpendPolicy from hua-domain`)
    }
  }
  const { name, description } = copy[options.locale]
  const general = standard.filter(row => !['persona', 'agent-instructions', 'time-context'].includes(row.id ?? ''))
  const domain = options.plugins.map(row => row.name === spend
    ? { ...row, config: { locale: options.locale, sessionBudget: options.sessionBudget } } : row)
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
        isolate: { huaTools: true, huaFacts: true, huaSpendPolicy: true },
        config: domain,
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
}
