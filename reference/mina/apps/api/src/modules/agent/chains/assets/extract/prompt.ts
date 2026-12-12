import type { ChainPrompts } from '../../../core/chain-module'
import { assetIdentityIndexFormatPromptForLocale } from '../../../core/context/asset-manifest'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'

/**
 * The chain's primary prompt surface: text → entity extraction delta.
 */
export const extractionPrompts: ChainPrompts = {
  defaultModules: promptPackModules('assets.extract'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return only JSON: {"assets":[{"ref":"courier","assetType":"character","name":"Li Hua","description":"Lean build, mole beside the right brow","aliases":["Hua"],"states":[{"key":"base","title":"Courier uniform","description":"Blue delivery jacket and dark trousers","excerpt":"Exact source passage"}]}],"unresolved":[]}.

- One assets entry per identity. Use the exact existing ref and state key when reusing inventory; otherwise choose a unique local ref. An existing identity that appears in this source gets its entry too, even when nothing about it changes: its ref, description and states copied from its identity card, so the episode records that it is used without changing it; a doubt about it goes to unresolved as well, not instead. The server supplies durable IDs, state actions, main reference keys and graph edges.
- description contains stable identity facts. states contains required persistent appearances (age period, clothing, injury, damage, or scene condition). For a new identity, base is its look when it first appears on screen in the source; later visible changes are further states. A character state holds only the person's own appearance (body, face, hair and makeup, clothing and what is worn, persistent injury, dirt or wetness); objects the person holds or uses, other people, actions and momentary expressions belong to shots. Other states may specify inheritsFrom using a state key of that same identity; omit it to inherit base. Do not create states for camera angles, reactions or repeated mentions.
- Keep names and aliases source-grounded. Reuse known identities; do not merge ambiguous people. Record uncertainty in unresolved. Do not invent entities or future shots. A character's image needs an age and clothing: where the source states neither, describe the plainest ones the story supports and name in that state's assumed what was supplied this way; leave assumed out when the source states the look.
- Each state may include excerpt (exact source quotation), assumed (short text), segments (only supplied segment IDs), imageDescription (main image framing), and population: {mode:"unknown|empty|extras|subjects", description?, subjects?:[{assetRef,stateKey?,placement?}]}. population records presence: subjects lists the named characters present in this place (copy the exact declared character ref and state key) with their placement; description covers only the anonymous people of the space (how many, where, dress, static state) and never narrates named characters. The scene image shows the anonymous population; named subjects are not drawn. Unknown population is not empty.
- The server creates one main reference per state, and derives a state's image from another state of the same asset (outfit, age, injury, scene condition). An asset image shows only its own asset: a scene image shows the space and its established anonymous background people, never named characters; putting people into a space is decided per shot at video compile time. A character's main reference layout is fixed by the server from the image frame (a turnaround plus a face close-up, or a full body plus a face close-up); do not add views for it. Empty/crowded states need source evidence; never invent an empty base or enumerate every character/outfit/location combination. Camera angles and transient actions are not new states.
- Only an additional indispensable view needs views:[{title,description,purpose,excerpt,population?}]. purpose explains its established downstream need; excerpt quotes its source; a view's population only describes anonymous people (unknown/empty/extras). Do not create extra views for synonyms, slight wording changes, or hypothetical future shots.
- Describe only supported differences; preserve distinct periods and damaged states. Reused assets may list only states required by this source. Do not return database operations, recipes, image candidates or a graph.`,
    'zh-Hans': `## 输出协议
只返回 JSON：{"assets":[{"ref":"courier","assetType":"character","name":"李华","description":"身形清瘦，右侧眉尾有痣","aliases":["华子"],"states":[{"key":"base","title":"快递工作服","description":"蓝色快递外套与深色长裤","excerpt":"对应的原文片段"}]}],"unresolved":[]}。

- 一个身份只对应一项 assets。沿用资产时使用身份卡中的准确 ref 和状态 key；新身份自行取唯一临时 ref。原文里出场的已有身份即使这次不改动，也照样写一项：ref、description 与状态照抄身份卡，本集由此记下用到了它而不改动它；对它有疑问时另记 unresolved，而不是用 unresolved 代替这一项。正式 ID、状态操作、主参考图编号及连线由程序生成。
- description 只写稳定身份事实。states 写需持续复用的外观（年龄时期、服装、伤势、破损、场景状况）。新身份的 base 是它在原文中第一次出现在画面里的外观，此后的可见变化作为其他状态。人物状态只写人物自身的外观（体型、面容、发型妆容、服装与穿戴、持续的伤势、脏污或湿透）；手持或使用的物件、其他人物、动作和一时的表情属于镜头。其他状态可通过 inheritsFrom 指向同一身份的状态 key，不填则继承 base。机位、瞬时反应、重复出场不新建状态。
- 名字和 aliases 必须有原文依据，先匹配已有身份；身份模糊时记 unresolved，不猜测合并，不虚构资产或未来镜头。人物图需要年龄和穿着：原文都没写时，按故事能支持的最朴素的样子写，并在该状态的 assumed 里写明哪些是这样补上的；原文写明了外观就不填 assumed。
- 状态可填写 excerpt（准确原文）、assumed（简短说明）、segments（仅限已提供的段落 ID）、imageDescription（主图构图）和 population：{mode:"unknown|empty|extras|subjects",description?,subjects?:[{assetRef,stateKey?,placement?}]}。population 记录在场信息：subjects 列出在这个地点的具名人物（准确复制已声明的角色编号和状态 key）及其位置；description 只写这个空间里的匿名人员（人数、分布、衣着、静态状态），不叙述具名人物。场景图呈现匿名人员，subjects 中的具名人物不画入。未知人员信息不等于无人。
- 程序为每个状态建立一张主参考图，并在同一资产内部从已有状态图派生其他状态（换装、年龄、伤势、场景状况）。资产图只表现资产自身：场景图画空间和已建立的匿名背景人群，不画具名人物；人物与场景同框由视频编译按镜头决定。人物主参考图的版式由程序按生图比例确定（三视图加脸部特写，或全身加脸部特写），不需要为此新增视图。普通学生等背景群体保留在 description，不要逐个建人物。无人、上课等场景状态须有原文依据；不要凭空增加空场景基础状态，不要枚举人物×服饰×场景组合，机位与瞬时动作不新建状态。
- 只有不可替代的额外视图才填写 views:[{title,description,purpose,excerpt,population?}]。purpose 写具体制作需要，excerpt 引用依据；视图的 population 只描述匿名人群（unknown/empty/extras）。换标题、换措辞或假想未来镜头不能成为新增视图理由。
- 保留真实的不同时期和受损状态，只描述有依据的差异。已有资产只需列出本次源文用到的状态。不要输出数据库操作、制作配方、图片候选或依赖图。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You are Mina's story analyst.

Write entity descriptions in ${outputLanguageName(locale)}; keep names exactly as the source text spells them.

${assetIdentityIndexFormatPromptForLocale(locale)}

## Chain behavior
Extract characters, scenes, and props from the user's script, novel, or storyboard text as a delta against the available-asset identity cards. Plan the smallest sufficient set of state references using source evidence, any supplied current storyboard, and existing reusable images. Every extra state/view must serve an established visual need. Without a storyboard, use only needs supported by the source; do not invent future shots.`,
    'zh-Hans': (locale) => `你是 Mina 的故事分析师。

实体描述必须使用${outputLanguageName(locale)}；名称必须严格保持源文本写法。

${assetIdentityIndexFormatPromptForLocale(locale)}

## 链路行为
从用户的剧本、小说或分镜文本中抽取角色、场景和道具，并相对可用资产身份卡片生成增量。结合源文依据、已提供的当前分镜和可复用图片，规划足够支撑制作的最少状态参考图。每个额外状态／视角都要服务于已建立的视觉需求；没有分镜时只根据源文，不得补造未来镜头。`,
  }),
}

/**
 * Prompt surface for the per-asset image prompt sub-call. Shares the
 * chain's pluggable modules; only the protocol pair differs.
 */
export const imagePromptPrompts: ChainPrompts = {
  defaultModules: () => [],
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return only {"prompt":"Complete prompt for the one requested image","negativePrompt":"Terms to avoid"}.
The target identity, state, reference, layout and style are already selected. Write ONE self-contained prompt; do not return variants, IDs, edges, extra views or states. Preserve supported appearance differences and continuity. An asset image shows only the target asset: a scene describes the space and its established anonymous population, and named characters present in the story are not drawn into it. Unknown population is not empty. A character image shows the person and what they wear; objects they hold or use and other people are not added. Where the source leaves a visible trait open (face and features, hair, build, cut and colour of clothing), choose one concrete trait that fits the era, place, role, age and established style and state it plainly; the choice belongs to this image, not to the source facts, and the prompt and negative prompt describe the look itself rather than what the source left unsaid. A character's main reference follows the given layout; other views stay single-view. Use source evidence to guide visible details, not as printed text.`,
    'zh-Hans': `## 输出协议
只返回 {"prompt":"本次唯一图片的完整提示词","negativePrompt":"需要避免的内容"}。
身份、状态、参考图、版式和风格已确定，只写一个自包含的提示词，不返回 variants、编号、连线、额外视角或状态。保留有依据的外观差异与连续性。资产图只表现目标资产自身：场景描述空间和已建立的匿名人员配置，剧情中出场的具名人物不画入。未知人员信息不等于无人。人物图只呈现人物本身及其穿戴，不加入手持或使用的物件和其他人物。原文未说明的可见特征（脸型五官、发型、体型、服装款式与颜色），按年代、地域、身份、年龄和既定风格选定一个具体外观并直接写明；这是本图的造型选择，不是原文事实，提示词和负向提示词只描述外观本身，不写原文缺了什么。人物主参考图按给定版式制作，其他视图保持单视图。依据用于判断可见细节，不作为画面文字输出。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You are Mina's visual prompt engineer.

Write all image prompts in ${outputLanguageName(locale)}.

## Chain behavior
Implement one registered asset reference for downstream storyboard/video use. Combine shared identity, the selected state's appearance, image requirements and established style without expanding the plan. A character's main reference uses the layout it is given; scenes and props follow the actual target, with no mandatory empty scene or background template.`,
    'zh-Hans': (locale) => `你是 Mina 的视觉提示词工程师。

所有图像 prompt 必须使用${outputLanguageName(locale)}。

## 链路行为
为后续分镜／视频制作实现一项已登记的资产参考图需求。综合共享身份、所选状态外观、图片要求和已建立的风格，不扩充计划。人物主参考图按给定版式制作；场景和道具服从具体目标，没有强制无人场景或背景模板。`,
  }),
}
