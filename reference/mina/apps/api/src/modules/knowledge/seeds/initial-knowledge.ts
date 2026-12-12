import { KnowledgeBaseContentSchema, KnowledgeEntityContentSchema, KnowledgeSourceMetadataSchema, type KnowledgeEntityKind } from '@mina/contracts/modules/knowledge'
import { contentFingerprint, textHash } from '../domain/content-fingerprint'
import { expressionGroups } from './expressions'
import { seedMethods, type SeedSourceKey } from './methods'

/** Immutable edition. Future content editions must use a new version; never rewrite
 * installed content, approval history or frozen releases in place. */
export const INITIAL_KNOWLEDGE_PACK = 'seedance-performance-combat-v1'
export const INITIAL_KNOWLEDGE_ACTOR = 'system:initial-knowledge'
export const seedId = (kind: string, key: string) => `initial-v1:${kind}:${key}`
const allStages = ['storyboard', 'image_prompt', 'video_prompt'] as const
const movingStages = ['storyboard', 'video_prompt'] as const
export const initialBases = [
  ['performance', '角色表演与微表情', '情绪弧线；喜悦、悲哀、愤怒、惊恐、轻视、羞涩的可见动作。静态画面与连续视频分开表达。'],
  ['voice', '对白语气与声音表演', '已有对白的音量、语速、停顿与尾音；不改原台词，不向无对白任务添加语音。'],
  ['camera', '分镜、机位与 Seedance 2 格式参考', '空间机位、六字段分镜、六层提示结构、连续性及按画风选用的限制。保留系统既有协议。'],
  ['duel', '双人打斗与动作摄影', '仅明确1v1时采用的双向攻防、连击计数、空中换位、运镜、打击反馈。资产与结局服从当前任务。'],
  ['crowd', '群体战斗、割草与 CG 场面', '仅明确1vN或割草时采用的大招分段、留痕、补位反扑、空间清理；CG风格另按style条件选用。'],
].map(([key, name, description]) => ({ key: key!, id: seedId('base', key!), versionId: seedId('base-version', key!), content: KnowledgeBaseContentSchema.parse({ name, description, routingSummary: description, enabledStages: key === 'voice' ? movingStages : allStages }) }))

const sourceDefinitions: Record<SeedSourceKey, { base: string; title: string; metadata: ReturnType<typeof KnowledgeSourceMetadataSchema.parse> }> = {
  emotion: { base: 'performance', title: 'Seedance 2.0 情绪与语气提示词写法手册（用户提供摘录）', metadata: KnowledgeSourceMetadataSchema.parse({ declaredDate: '2026-05-28', source: '用户提供；自述来源 seedance-prompt-engineering.md §30.4.1 / §31 / §32 / §39', usageNotes: '本文件是用于初始知识的原文证据摘录集合，非完整原始文件。模型理解、{}稳定性和标点效果均为作者经验，尚无本项目视频验证。', missingSections: ['引用的 seedance-prompt-engineering.md 完整文件未提供。'] }) },
  expressions: { base: 'performance', title: 'Seedance 2.0 微表情物理描述词库（已提供的53条摘录）', metadata: KnowledgeSourceMetadataSchema.parse({ author: '末鹿 ©末鹿（按用户提供资料署名）', declaredDate: '2026-05-23', source: '用户提供《100组 Seedance 2.0 微表情提示词》节选', usageNotes: '原题称100组，实际收到6类、28组、53条。保留原文证据；执行文本去除女孩默认主语、比喻和五官变形要求。掍脸/掌脸归为掩面，扭捰归为扭捏，原词保留为别名。', missingSections: ['所谓100组的剩余72组未提供，不能据此声称完整收录100组。'] }) },
  camera: { base: 'camera', title: 'Seedance 2.0 核心技能速查手册（用户提供摘录）', metadata: KnowledgeSourceMetadataSchema.parse({ declaredDate: '2026-05-25', source: '用户提供；自述摘自 .windsurf/rules/seedance-prompt-engineering.md', usageNotes: '六层/六字段作为作者模板参考；不覆盖平台响应格式、真实时长、声音策略或用户约束。未验证所谓新格式全面优于旧格式。', missingSections: ['来源完整规则文件和对比实验产物未提供。'] }) },
  combat: { base: 'duel', title: '打斗割草技能·用户确认写法（去重摘录）', metadata: KnowledgeSourceMetadataSchema.parse({ declaredDate: '2026-09-21', source: '用户粘贴 epic-fight-grass-prompt-skill 第一部分；两份相同内容去重为一份', usageNotes: '仅将粘贴内容视为知识材料，文内“用户确认”属于原作者上下文，不代表本项目已验证。原作者本机图片未包含，不继承角色、武器、结局、工具执行权或MJ资产要求。技术画质词属于风格意图，不承诺模型支持。', missingSections: ['第二部分：已确认30秒打斗完整范例未提供。', '第三部分：已确认30秒割草完整范例未提供。', '第四部分：9.21原始技能完整原文及完整能力库未提供。', '原作者人物、武器、场景和对手图片未提供。'] }) },
}
interface Evidence { id: string; key: string; quote: string }
const evidence: Record<SeedSourceKey, Evidence[]> = { emotion: [], expressions: [], camera: [], combat: [] }
function cite(source: SeedSourceKey, key: string, quote: string) {
  const id = seedId('span', key)
  evidence[source].push({ id, key, quote })
  return [{ spanId: id, role: 'support' as const }]
}
const unverified = { level: 'unverified', notes: '依用户提供资料做文本提炼；未调用视频/图片模型验证，不是供应商能力承诺。系统种子入库许可不等同人工实测。' }
const entries: { key: string; group: string; base: string; kind: KnowledgeEntityKind; content: ReturnType<typeof KnowledgeEntityContentSchema.parse> }[] = []
const groups = [
  ...expressionGroups.map(group => ({ key: group.key, base: 'performance', title: group.title, source: 'expressions' as const, quote: group.title })),
  { key: 'performance', base: 'performance', title: '通用表演与情绪规划', source: 'emotion' as const, quote: '面部肌肉指令（微表情） → 嵌入「主体动作/表情」字段' },
  { key: 'voice', base: 'voice', title: '已有对白的发声控制', source: 'emotion' as const, quote: '发声方式指令（语气） → 嵌入台词 {} 前的动作描写' },
  { key: 'camera', base: 'camera', title: '分镜与物理机位', source: 'camera' as const, quote: '每段/每镜必须6必填 + 1可选字段：' },
  { key: 'duel', base: 'duel', title: '双人对决 1v1', source: 'combat' as const, quote: '打斗' },
  { key: 'crowd', base: 'crowd', title: '群体战斗 割草 1vN', source: 'combat' as const, quote: '割草' },
]
for (const group of groups) entries.push({ key: `concept-${group.key}`, group: group.key, base: group.base, kind: 'concept', content: KnowledgeEntityContentSchema.parse({ title: group.title, summary: `初始资料的场景分类：${group.title}；具体方法依各条目的适用条件。`, content: { principle: '分类概念不直接注入提示词。' }, applicability: { stages: group.base === 'voice' ? movingStages : allStages }, provenanceKind: 'inferred', validation: unverified, projections: [], sources: cite(group.source, `concept-${group.key}`, group.quote) }) })
for (const group of expressionGroups) for (const [key, title, quote, physical] of group.rows) {
  const staticText = physical.split('；视频中')[0]!.replace(/[。；]$/, '') + '。'
  const entryKey = `expression-${key}`
  entries.push({ key: entryKey, group: group.key, base: 'performance', kind: 'method', content: KnowledgeEntityContentSchema.parse({
    title: `${title}：可见表演线索`, aliases: [title, ...(key === 'cover-face' ? ['掌脸', '掍脸'] : key === 'fidget' ? ['扭捰'] : [])], summary: `${group.title}。${staticText}`,
    content: { principle: physical, positiveExamples: [staticText], failureModes: ['不照搬原文的女孩身份，不将情绪比喻变成眼部特效，不改变角色五官结构。', '单幅图片只保留一个可见姿势；不添加音效、对白或时间变化。'] },
    applicability: { stages: allStages }, provenanceKind: 'anecdotal', validation: unverified,
    projections: [
      { stage: 'image_prompt', slot: 'performance', text: `仅当原剧情需要${title}时，选用静态姿势：${staticText} 保留当前角色身份与正常五官，按景别取舍，不添加声音或动作过程。` },
      ...movingStages.map(stage => ({ stage, slot: 'performance', text: `仅当原剧情需要${title}时选用：${physical} 与前后表演连续，服从原角色、动作和声音策略，不新增对白。同期对白期间嘴部随原台词发音，闭唇姿势仅用于未发声间隙；画外音不要求说话口型。` })),
    ], sources: cite('expressions', entryKey, quote.includes('：女孩') ? quote : `${title}：${quote}`),
  }) })
}
for (const method of seedMethods) {
  const stages = method.stages ?? [...movingStages]
  entries.push({ key: method.key, group: method.group, base: groups.find(group => group.key === method.group)!.base, kind: 'method', content: KnowledgeEntityContentSchema.parse({
    title: method.title, summary: method.text, content: { principle: method.text, failureModes: ['不得覆盖用户当前任务、既有输出协议、真实资产绑定、对白原文和供应商参数限制。'] },
    applicability: { stages, modelIds: method.modelIds ?? [], when: method.when ?? null }, provenanceKind: 'anecdotal', validation: unverified,
    projections: stages.map(stage => ({ stage, slot: method.slot, text: method.text })), sources: cite(method.source, method.key, method.quote),
  }) })
}
export const initialEntities = entries.map(entry => ({ ...entry, id: seedId('entity', entry.key), versionId: seedId('entity-version', entry.key), baseId: seedId('base', entry.base) }))
export const initialRelations = initialEntities.filter(entry => entry.kind !== 'concept').map(entry => ({
  id: seedId('relation', entry.key), versionId: seedId('relation-version', entry.key), fromEntityId: entry.id, fromVersionId: entry.versionId,
  toEntityId: seedId('entity', `concept-${entry.group}`), toVersionId: seedId('entity-version', `concept-${entry.group}`), evidenceSpanId: entry.content.sources[0]!.spanId,
}))
export const initialSources = (Object.entries(sourceDefinitions) as [SeedSourceKey, typeof sourceDefinitions[SeedSourceKey]][]).map(([key, definition]) => {
  const text = evidence[key].map(item => item.quote).join('\n\n')
  const hash = textHash(text)
  let offset = 0
  const spans = evidence[key].map((item, ordinal) => {
    const start = offset; offset += Array.from(item.quote).length + 2
    return { id: item.id, documentVersionId: seedId('document-version', key), ordinal, headingPath: [definition.title, item.key], charStart: start, charEnd: offset - 2, quote: item.quote, quoteHash: textHash(item.quote), pageStart: null, pageEnd: null }
  })
  return { ...definition, key, id: seedId('document', key), versionId: seedId('document-version', key), text, hash, objectKey: `platform/knowledge/builtin/${INITIAL_KNOWLEDGE_PACK}/${key}/${hash}.txt`, spans }
})
export const initialManifest = {
  baseVersionIds: initialBases.map(base => base.versionId).sort(),
  entityVersionIds: initialEntities.map(entity => entity.versionId).sort(),
  relationVersionIds: initialRelations.map(relation => relation.versionId).sort(),
}
export const INITIAL_KNOWLEDGE_HASH = contentFingerprint({ pack: INITIAL_KNOWLEDGE_PACK, bases: initialBases, entities: initialEntities, relations: initialRelations, sources: initialSources })
export const initialKnowledgeSummary = () => ({ pack: INITIAL_KNOWLEDGE_PACK, hash: INITIAL_KNOWLEDGE_HASH, bases: initialBases.length, documents: initialSources.length, expressions: expressionGroups.reduce((count, group) => count + group.rows.length, 0), entities: initialEntities.length, concepts: initialEntities.filter(entity => entity.kind === 'concept').length, projections: initialEntities.reduce((count, entity) => count + entity.content.projections.length, 0), relations: initialRelations.length, validation: 'unverified', missingSections: initialSources.flatMap(source => source.metadata.missingSections) })
export function readInitialKnowledgeSource(objectKey: string) {
  const source = initialSources.find(item => item.objectKey === objectKey)
  return source ? { body: new TextEncoder().encode(source.text), contentType: 'text/plain; charset=utf-8' } : undefined
}
