/** 导演 preset 独占的操作指南。 */
import { readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { BUNDLED_SKILL_RANK, type SkillCandidate } from '@deepseek-ai/dsh-skill'

export const name = 'hua-director-skills'
export const inject = ['skills']

function markdownGuide(guideName: string, description: string, revision: number) {
  return {
    name: guideName,
    description,
    async load(signal?: AbortSignal) {
      const file = new URL(`../${guideName}/SKILL.md`, import.meta.url)
      const raw = await readFile(file, { encoding: 'utf8', signal })
      const instructions = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
      return { revision, instructions }
    },
  }
}

const guides = [
  markdownGuide('director-brief', '需要澄清创作目标、编写或修订剧本时使用。', 2),
  { name: 'director-look', description: '需要确定视觉风格、提取或绑定角色、场景和道具时使用。', load: () => import('./look.ts') },
  { name: 'director-board', description: '需要制作、修改分镜或从现有分镜编译生成计划时使用。', load: () => import('./board.ts') },
  { name: 'director-finish', description: '已有素材，需要看片、逐镜复核或选片合成时使用。', load: () => import('./finish.ts') },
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
 * @param ctx - 导演 preset 的插件上下文。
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
