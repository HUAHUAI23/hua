import type { PlaybookStage } from '@mina/contracts/modules/screenwriting'
import { normalizeScriptStage } from '@mina/contracts/modules/screenwriting'
import type { MinaLocale } from '@mina/i18n'
import { authoredZhStageSteps } from './authored-zh.generated'
import { blankStage, episodeOutlineStage, episodeScriptStage } from './stage-presets'

/** The default short-drama method's skeleton: two whole-work stages and the
 * two episode templates, before the authored steps are laid over them. */
export const shortDramaSkeleton = (locale: MinaLocale): PlaybookStage[] => {
  const zh = locale === 'zh-Hans'
  return [
    blankStage(locale, 1, { docType: 'synopsis_package', title: zh ? '梗概' : 'Synopsis',
      openingMessage: zh ? '这一阶段帮助你把故事想法整理成可继续推进的梗概。你可以直接在下方输入想法或修改要求并发送，也可以点击“运行”让 AI 先给出第一版。' : 'This stage turns your story idea into a workable synopsis. Enter an idea or request below and send it, or click “Run” to let AI draft the first version.',
      instruction: zh ? '协助作者明确想表达的故事、受众、主角与核心冲突。尊重已有文本，信息不足时给出可编辑的创作选择。交付完整故事构思，用适合作品的自然语言组织，不要求固定分类、标记或字数。' : 'Help the author explore the story, audience, protagonist and central conflict. Respect imported work. Offer editable choices where information is missing. Deliver a useful concept in natural language; no fixed taxonomy, markers or length.' }),
    blankStage(locale, 2, { docType: 'outline_package', title: zh ? '大纲' : 'Outline',
      openingMessage: zh ? '这一阶段把梗概整理成完整的大纲，明确事件、人物关系、因果和结局。你可以输入补充要求并发送，也可以点击“运行”开始生成。' : 'This stage turns the synopsis into a complete outline with events, relationships, causality and an ending. Add a request and send it, or click “Run” to begin.',
      instruction: zh ? '根据作者已有材料组织故事事件、人物关系、因果与结局，交付可用于分集的完整故事。结构和篇幅由故事需要决定；不强制十序列、人物八要素或事件等级。缺少前置材料时直接根据项目需求创作。' : 'Develop events, relationships, causality and an ending from the available material. Deliver a complete story suitable for episode planning. Let the story determine structure and length. No ten-sequence or character-element requirements. Work from the project brief if earlier material is absent.' }),
    episodeOutlineStage(locale, 3),
    episodeScriptStage(locale, 4),
  ]
}

const stepGuidance: Record<number, string[]> = {
  1: [
    '梳理已选材料中的初始创意、冲突、因果和受众共鸣，交付独立的创意诊断与故事构想。给出有依据的选择，保留作者尚未决定的问题。',
    '参考已选的创意诊断，交付独立的故事原型与叙事驱动方案。说明必要支撑、主要冲突和推进方式；可以改写参考中的构想。原型可混合或自定。',
    '参考已选结果，交付独立的主角设计：外在处境、内在欲望、矛盾、关键选择和共情入口。解释这些设计如何服务故事，并保留待定选择。',
    '参考已选的创意与人物设计，交付独立的信息差与情绪推进方案，写清观众与人物各自掌握的信息、揭示次序和情绪变化。',
    '这是本阶段的成果步骤。整合已选的创意、原型、人物与信息差结果，交付可供大纲使用的完整梗概。处理材料间的矛盾，保留作者选择与必要细节；不输出方法执行记录。',
  ],
  2: [
    '依据已选梗概或初始材料，交付独立的全剧目标与戏剧落差方案，说明现实处境、人物期望及两者的差距。双指针可用自然语言描述。',
    '依据已选目标，交付独立的事件骨架与人物弧光方案，串联事件并倒推主角动机与价值变化。十序列和八要素可按作品需要调整。',
    '参考已选事件骨架，交付独立的张力与事件密度方案，说明推进、挫折、转折、危机代价和后果。不为固定数值补造苦难。',
    '参考已选结果，交付独立的人物关系与对抗方案，写清动机、合作、阻碍与角色功能。允许多方对抗或非反派型阻碍。',
    '交付独立的剧情、人物与情绪目标审阅及修订方案。基于已选结果定位因果断裂，给出具体修订文本，保留作者刻意设置的留白。',
    '这是本阶段的成果步骤。整合已选事件、张力、人物关系与修订方案，交付完整全剧大纲及供切集参考的事件安排。体量用自然语言描述，不套用固定跨集额度。',
  ],
  3: [
    '根据全剧集数和已选故事材料，为当前批次每集分别交付独立的事件分配与承接方案。商业节点按作者意图安排，不越过批次写后续集。',
    '参考本集已选结果，交付独立的情绪细节与节奏方案，写清主情绪、具体细节、蓄能和释放。QDN是可选表达，允许自然语言与其他情绪模型。',
    '参考本集已选结果，交付独立的期待建立与兑现方案。跨集铺垫、局部释放与开放结尾均可使用，不强制单集包含完整四段。',
    '参考本集已选结果，交付独立的集尾与承接方案，说明结束位置、追看动力和延后兑现的事件。允许悬念、情感、反转或自然收束。',
    '参考本集已选结果，交付独立的表里博弈与视听意图方案，写清关键交锋的表面表达、真实意图、动作与环境。保留人物差异与沉默，不机械补写OS。',
    '这是本阶段的成果步骤。整合每集已选结果，分别交付完整分集细纲，写清事件、人物选择、情绪推进、表现意图和前后承接。允许自定标题与篇幅。',
  ],
  4: [
    '依据已选的同集细纲或作者材料，交付独立的本集创作规划：核心看点、因果、表现重点与场景意图。只写本步规划。',
    '依据已选材料，交付独立的人物表现方案：本集人物动态变化、动机、语言风格与动作特征。计划状态不可当作已经发生的事实；未提供的人物资料或前集正文不可假称已读取。',
    '参考已选创作规划、人物方案或作者材料，交付独立的场景与视觉方案，写清进入点、画面细节、环境、声音和道具作用。尊重作者文体。',
    '综合本集已选参考，交付独立的完整正文初稿。场景、对白和节奏服务表达；无需内部标记、比例标签或固定四段结构。',
    '以已选正文初稿及其他参考为依据，交付独立的精修正文，完善对白、动作、人物声音与表里博弈。保留有效场景与因果。',
    '这是本阶段的成果步骤。整合本集已选稿件与方案，处理差异并优化转场、叙事剪辑、收尾和连续性，交付完整分集正文。保留作者文体与有效表达，不附带方法执行记录。',
  ],
}

const chineseTitles: Record<number, string[]> = {
  1: ['创意诊断与受众共鸣', '故事原型与叙事驱动', '主角设计与共情入口', '信息差与情绪推进', '完整梗概'],
  2: ['全剧目标与戏剧落差', '故事骨架与人物弧光', '张力变化与事件密度', '人物关系与对抗设计', '剧情、人物与情绪目标', '完整大纲'],
  3: ['分集安排与商业节点', '情绪细节与节奏规划', '期待建立与兑现', '集尾设计与前后承接', '表里博弈与视听意图', '分集细纲'],
  4: ['本集创作规划', '人物变化与语言风格', '场景与视觉规划', '完整正文初稿', '对白与动作精修', '分集正文'],
}
const englishGuidance: Record<number, string[]> = {
  1: [
    'Deliver an independent diagnosis of the selected idea: conflict, causality, audience resonance and open choices.',
    'Deliver an independent archetype and narrative-drive plan from the selected references. Mixed archetypes are welcome.',
    'Deliver an independent protagonist design covering situation, desires, contradictions, choices and empathy.',
    'Deliver an independent information-gap and emotional progression plan: who knows what, when revelations occur and how they affect the audience.',
    'Stage result: integrate the selected ideas, archetype, protagonist and information design into a complete synopsis. Resolve contradictions while respecting author choices.',
  ],
  2: [
    'Deliver an independent plan for the overall goal and the gap between reality and desire, based on selected material.',
    'Deliver an independent event structure and character arc. Ten sequences and eight elements are adaptable tools.',
    'Deliver an independent tension and event-density plan covering progression, setbacks and consequences without numerical suffering targets.',
    'Deliver an independent relationship and opposition plan. Include cooperation and obstacles beyond villains.',
    'Deliver an independent review and concrete revision plan for plot, character and emotional goals. Respect intentional ambiguity.',
    'Stage result: integrate the selected plans and revisions into a complete outline with events suitable for episode allocation.',
  ],
  3: [
    'Deliver a separate event-allocation and continuity plan for each episode in the current batch from selected story material and the total episode count.',
    'Deliver an independent emotional-detail and rhythm plan for each episode. QDN and other emotional models are optional.',
    'Deliver an independent expectations and payoff plan. Cross-episode buildup and open endings are welcome.',
    'Deliver an independent episode-ending and continuation plan, preserving deferred payoffs and intentional closure.',
    'Deliver an independent subtext and audiovisual-intent plan, respecting silence and distinct voices.',
    'Stage result: integrate the selected results into a complete outline for each episode with events, choices, emotions and continuity.',
  ],
  4: [
    'Deliver an independent episode writing plan from the selected outline or author material: key events, causality and scene intentions.',
    'Deliver an independent character-performance plan from selected references. Planned changes are not established facts; do not claim access to absent profiles or previous scripts.',
    'Deliver an independent scene and visual plan from the selected references, covering entrances, details, environment, sound and props.',
    'Deliver an independent complete first draft from selected references. No internal markers, fixed ratios or phase labels are required.',
    'Deliver an independent polished script based on the selected draft and plans. Improve dialogue, action, subtext and voice.',
    'Stage result: integrate the selected drafts and plans, resolve differences, refine transitions and continuity, and deliver the complete episode script.',
  ],
}

const englishTitles: Record<number, string[]> = {
  1: ['Idea, story diagnosis and audience', 'Archetype and story drive', 'Protagonist and empathy', 'Information gaps and emotional progression', 'Complete synopsis'],
  2: ['Overall goal and dramatic gap', 'Story structure and protagonist arc', 'Tension and event density', 'Relationships and opposition', 'Plot, character and emotional goals', 'Complete outline'],
  3: ['Episode allocation and milestones', 'Emotional detail and rhythm', 'Expectations and payoff', 'Episode ending and continuation', 'Subtext and audiovisual intentions', 'Episode outlines'],
  4: ['Episode writing plan', 'Character changes and voice', 'Visual and scene planning', 'Complete first draft', 'Dialogue and action polish', 'Episode scripts'],
}

/** The default method: the short-drama skeleton with the authored steps,
 * each step owning an independent text, and its two episode stages linked. */
export const defaultMethodStages = (locale: MinaLocale): PlaybookStage[] => linkEpisodeStages(authoredStages(locale))

const OUTLINE_STAGE = 3
const SCRIPT_STAGE = 4

/**
 * Episode scripts follow episode outlines, so an author can outline a few
 * episodes, script them and come back. The link also sets what each reads of
 * the other by default (see `scriptTimelineSources`).
 */
function linkEpisodeStages(stages: PlaybookStage[]): PlaybookStage[] {
  return stages.map(stage => stage.stage === SCRIPT_STAGE && stage.episodic ? { ...stage, episodic: { ...stage.episodic, follows: OUTLINE_STAGE } } : stage)
}

const authoredStages = (locale: MinaLocale): PlaybookStage[] => shortDramaSkeleton(locale).map(stage => {
  const number = stage.stage as 1 | 2 | 3 | 4
  const sources = authoredZhStageSteps[number]
  return normalizeScriptStage({
    ...stage,
    steps: sources.map((source, index) => ({
      id: `step_${number}_${source.no}`, no: source.no,
      title: (locale === 'zh-Hans' ? chineseTitles : englishTitles)[number]![index]!,
      instruction: (locale === 'zh-Hans' ? stepGuidance : englishGuidance)[number]![index],
      modules: [...source.modules], mayActivate: [], writes: [],
      context: { includeInitialInput: true },
      checkpoint: 'required' as const,
    })),
  })
})
