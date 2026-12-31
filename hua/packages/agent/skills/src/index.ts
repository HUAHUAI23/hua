/** 按需读取的制片与插件制作指南。 */
import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { BUNDLED_SKILL_RANK, type SkillCandidate } from '@deepseek-ai/dsh-skill'

export const name = 'hua-director-skills'
export const inject = ['skills']

/** 示例与正文一起发给模型，不要求助手能读取安装目录。 */
const hostFiles = ['package.json', 'cordis.patch.yml', 'index.js']
const pluginExample = [...hostFiles, 'client.js', 'locale/zh.json', 'locale/en.json'].map(file => `example/${file}`)
const modelTemplate = [...hostFiles, 'review.js'].map(file => `template/${file}`)

function markdownGuide(guideName: string, description: string, revision: number, examples: readonly string[] = []) {
  return {
    name: guideName,
    description,
    async load(signal?: AbortSignal) {
      const file = new URL(`../${guideName}/SKILL.md`, import.meta.url)
      const raw = await readFile(file, { encoding: 'utf8', signal })
      const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
      const files = await Promise.all(examples.map(async (path) => {
        const source = await readFile(new URL(`../${guideName}/${path}`, import.meta.url), { encoding: 'utf8', signal })
        return `\`${path}\`\n\n\`\`\`${path.split('.').at(-1)}\n${source.trim()}\n\`\`\``
      }))
      return { revision, instructions: [body, ...files].join('\n\n') }
    },
  }
}

const guides = [
  markdownGuide('director-brief', '筹备短片或编写、修订剧本时使用。', 4),
  markdownGuide('director-look', '需要确定视觉风格、提取或绑定角色、场景和道具时使用。', 6),
  markdownGuide('director-board', '需要制作、修改分镜或从现有分镜编译生成计划时使用。', 6),
  markdownGuide('director-finish', '需要按分镜生成或重做镜头、跟踪任务、看片审阅、选版、合成成片、用 Blender 等外部程序制作或更新素材、导出画布或交给剪映继续编辑时使用。', 6),
  markdownGuide('hua-plugin', '用户要制作、修改或排查 Hua 插件，或要在界面上增加入口、面板、工具时使用。', 4, pluginExample),
  markdownGuide('model-plugin', '按接口文档接入或排查生图、生视频、中转站、认证及素材备案插件。', 5, modelTemplate),
]

const catalog: SkillCandidate[] = guides.map(guide => ({
  name: guide.name,
  description: guide.description,
  invocation: { modelInvocable: true, userInvocable: false },
  source: 'bundled',
  provider: name,
  rank: BUNDLED_SKILL_RANK,
  locator: guide.name,
}))

/** 注册随所在作用域释放的指南提供方。
 * @param ctx - Hua 助手的插件上下文。
 */
export function apply(ctx: Context): void {
  if (!scopeOf(ctx)) throw new Error('Director skills require a preset scope')
  ctx.skills.registerProvider(() => ({
    name,
    list: () => Promise.resolve(catalog),
    async get(candidate, { signal }) {
      const guide = guides.find(row => row.name === candidate.locator)
      if (!guide) return undefined
      const { revision, instructions } = await guide.load(signal)
      const version = `${guide.name}/v${revision}`
      // skill 工具只把正文和来源传给模型，因此正文也要携带版本。
      return { ...candidate, metadata: { version }, content: `# ${version}\n\n${instructions}` }
    },
  }))
}
