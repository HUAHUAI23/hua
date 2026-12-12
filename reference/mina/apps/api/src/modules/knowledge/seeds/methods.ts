import type { KnowledgeCondition, KnowledgeStage } from '@mina/contracts/modules/knowledge'

export type SeedSourceKey = 'emotion' | 'expressions' | 'camera' | 'combat'
export interface SeedMethod {
  key: string; group: string; source: SeedSourceKey; title: string; quote: string; text: string
  slot: 'performance' | 'sound' | 'camera' | 'action' | 'structure' | 'visual'
  stages?: KnowledgeStage[]; when?: KnowledgeCondition; modelIds?: string[]
}
export const dialogueCondition: KnowledgeCondition = { field: 'speech.hasDialogue', op: 'eq', value: true }
export const duelCondition: KnowledgeCondition = { field: 'scene.concepts', op: 'containsAny', value: ['duel', '1v1', '双人对决'] }
export const crowdCondition: KnowledgeCondition = { field: 'scene.concepts', op: 'containsAny', value: ['crowd-combat', '1vN', '割草'] }
const cgCondition: KnowledgeCondition = { field: 'style.keys', op: 'containsAny', value: ['cg', '3d', '国风CG', '3D'] }
const seedance2 = ['doubao-seedance-2-0-260128']

export const seedMethods: SeedMethod[] = [
  { key: 'physical-performance', group: 'performance', source: 'emotion', title: '把情绪意图转成可拍摄的身体表现', slot: 'performance', stages: ['storyboard', 'image_prompt', 'video_prompt'],
    quote: '摄影机拍不到"情绪"本身，只能拍到情绪的身体表演和物理痕迹。',
    text: '保留剧情已有的情绪意图，在主体动作或表情中选择少量可见线索：眉头位置、眼睑开合、嘴角方向、下颌松紧、手部姿势。不要只用“伤心地”“愤怒地”替代表演，也不要把所有肌肉同时拉满。保持角色身份、年龄、原有面部结构；不统一改成女孩。抽象情绪可作规划标签，执行描述落在身体上。' },
  { key: 'rhythm-curve', group: 'performance', source: 'emotion', title: '单条情绪弧线与连续表演', slot: 'performance',
    quote: '每段视频只写一条情绪弧线，不要多线并行\n箭头数量 = 情绪转折点数量，通常 2-4 个节点\nRHYTHM CURVE 是给 Seedance 的「导演意图声明」，具体执行靠 TIME AXIS 里的微表情',
    text: '为同一片段选一条主情绪弧线，通常用2—4个状态节点；N个节点之间是N-1个箭头。把各节点落实到对应时刻的眉眼、口部、呼吸和姿势变化，过渡连续。示例：嘴唇闭合、肩部低垂 → 下唇轻颤、吸气分段 → 眉头逐渐舒展、下颌放松。不要在静态图片中要求完成整条时间变化。' },
  { key: 'expression-intensity', group: 'performance', source: 'expressions', title: '微表情强度、景别与生理边界', slot: 'performance', stages: ['storyboard', 'image_prompt', 'video_prompt'],
    quote: '直接复制粘贴 ≠ 最佳用法：应将描述内化为「肌肉记忆」，根据场景灵活组合',
    text: '按原剧情和景别选1—3个互相协调的可见表演线索；远景优先姿势，近景才补眼睑、嘴角与咬肌。比喻不转成字面特效：不因“眼里寒光/火苗”增加眼内发光，不因“眼神死寂”抹去正常眼部反光。不为表现情绪改变虹膜颜色、五官比例或凭空增加伤痕。' },
  { key: 'voice-formula', group: 'voice', source: 'emotion', title: '对白前的物理发声说明', slot: 'sound', when: dialogueCondition,
    quote: '场景状态 + 声音大小 + 语速快慢 + 停顿位置 + 尾音变化 + {台词}',
    text: '已有对白需要语气控制时，在主体动作描述中的台词前补声音大小、语速、停顿和尾音，结合已知呼吸状态。保留原台词逐字内容、说话者、已知语言和声音特征；停顿写在发声说明里，不擅改原文标点或增添台词。没有对白不新增语音，静态图片不写发声要求。' },
  { key: 'dialogue-markup', group: 'voice', source: 'emotion', title: '对白标签和拟声内容按当前协议选择', slot: 'sound', when: dialogueCondition, modelIds: seedance2,
    quote: '{} 对白标签整体不太稳定，拟声词内容更容易出问题\n更可靠做法：把台词/叫声融入动作描写（如「嘴巴大张兴奋尖叫"XXX"」），不用 {} 包裹\n如果必须用 {}，台词内容必须是完整的人话句子',
    text: '这份资料对{}既给出模板又报告不稳定，属于待验证的作者经验。遵循当前生成协议：允许自然语言时，将原台词置于动作描写后的引号中；已有协议要求{}时保留该协议，勿自行换格式。角色名呼喊、叫声和拟声词仅按原内容描述，不为凑完整句子补字。' },
  { key: 'voice-punctuation', group: 'voice', source: 'emotion', title: '停顿与尾音优先写在发声说明中', slot: 'sound', when: dialogueCondition,
    quote: '—— 破折号：拖长音，转折/犹豫\n， 逗号多用：制造停顿，增加思考真实感（"等一下，我想，先确认一件事。"）',
    text: '需要停顿时注明“在指定短语后稍停”，需要拖尾时注明“最后一个音节略延长”。~、！、……可作为作者标点习惯的参考，但不是可靠的模型控制协议；仅在用户允许改写台词时调整标点。关于破折号截断的说法尚无本项目实测，不自动删除原对白中的破折号。' },
  { key: 'six-layers', group: 'camera', source: 'camera', title: 'Seedance 2 六层提示结构参考', slot: 'structure', stages: ['video_prompt'], modelIds: seedance2,
    quote: 'Layer 1 [GLOBAL] — 片段级全局规则\nLayer 2 [FIXED RULES] — 漂移预防\nLayer 3 [SCENE] — 物理世界\nLayer 4 [RHYTHM CURVE] — 情绪强度弧线\nLayer 5 [TIME AXIS] — 时间轴分镜块\nLayer 6 [NEGATIVE CONSTRAINTS] — 反面约束',
    text: '当用户要求六层格式、且当前输出字段允许完整提示词时，依次组织[GLOBAL]全局参数、[FIXED RULES]已知身份与连续状态、[SCENE]场景、[RHYTHM CURVE]单条表演弧线、[TIME AXIS]执行段落、[NEGATIVE CONSTRAINTS]本次易错约束。它是组织参考，不替换系统JSON结构、工具参数、现有分镜协议或用户指定模板。分辨率、帧率、时长只采用实际任务与供应商支持值。' },
  { key: 'six-shot-fields', group: 'camera', source: 'camera', title: '六字段分镜的局部表达', slot: 'structure',
    quote: '焦段：XXmm\n光圈：f/X.X\n机位：摄影机位于 [主体] 的 [方位+偏移]，高度在 [参照]，以 [角度] 拍摄 [内容]，景别为 [景别]。\n构图：[构图法] + [主体占位描述]。\n运镜：[运镜类型]（英文术语）。\n主体动作/表情：[动作链 + 表情 + 环境互动]。台词{}和音效<>嵌入此行末尾。\n限制：[可选，强约束AI易错点]。',
    text: '允许自由分镜格式时，可用焦段、光圈、机位、构图、运镜、主体动作/表情六项，必要时补限制。已有结构化分镜字段则将这些信息映射到对应字段，不在字段外生成第二套响应。台词和音效仅来自已知剧本并服从当前声音协议；不为了填满字段杜撰资产、对白或不支持的相机参数。' },
  { key: 'camera-position', group: 'camera', source: 'camera', title: '机位的空间定位', slot: 'camera', stages: ['storyboard', 'image_prompt', 'video_prompt'],
    quote: '摄影机位于 [主体/对象] 的 [方位+偏移角度]，\n高度在 [具体部位参照]，\n以 [角度] 拍摄 [主体部位/动作]，\n景别为 [景别]。',
    text: '机位写清相对主体的方位、偏移、高度参照、俯仰角和景别。例如“摄影机在人物正前方偏右，高度略低于胸口，向上拍摄脸部，近景”。构图同时交代主体占位和环境锚点。静态图片只表达固定视角、焦段和构图，不加入运镜过程。' },
  { key: 'shot-mode', group: 'camera', source: 'camera', title: '一镜到底和硬切分镜分别组织', slot: 'structure',
    quote: '一镜到底：用 00:00·00:03 时间轴格式，开头声明 一镜到底，无切镜。\n多镜头硬切：用 【镜头1】、【镜头2】... 编号格式。\n绝对禁止混用时间轴 + 镜头编号。',
    text: '先按任务确定一镜到底或多镜头。一镜到底的分段表示连续动作，不能暗中换机位或硬切；多镜头可明确切点。来源的编号与时间轴互斥仅限其自有模板，不禁止系统分镜同时拥有shotId和时间字段。保持原时长与镜头数，不套用资料中12—18秒或30秒例子。' },
  { key: 'continuity-assets', group: 'camera', source: 'camera', title: '身份、参考素材和跨段状态锁定', slot: 'visual', stages: ['storyboard', 'image_prompt', 'video_prompt'],
    quote: '角色锚点：面部标记、发型、服装材质/轮廓/颜色、配饰\n身体比例锁定\n声音特征锁定\n参考图绑定：参考@image_1面部锁定 + 参考@image_2着装锁定',
    text: '锁定任务已知的面部标记、发型、服装、配饰和身体比例，使用当前真实资产编号。引用编号必须来自已绑定素材，资料中的@image_1等只是示例；缺图标记资产待补。视频下一段继承已知的手持物、衣物状态和角色位置；不把一个角色多角度拼图当多个角色，不把剑鞘当第二把剑。' },
  { key: 'scoped-negatives', group: 'camera', source: 'camera', title: '负面约束按画风和任务取舍', slot: 'structure', stages: ['storyboard', 'image_prompt', 'video_prompt'],
    quote: '无3D渲染CG感、无塑料皮肤\n虹膜不得变色\n眼部不得出现流血、血痕、血丝',
    text: '负面约束只覆盖本任务的具体易错点，并与正向要求一致。写实任务可约束塑料皮肤，国风CG任务不能同时套“无3D渲染CG感”。无字幕、无LOGO、无BGM、无额外角色等按用户需求选择，不能覆盖原剧情或有意设计。用保持身份与结构连续等局部要求替代整段无差别负面词堆叠。' },
  { key: 'duel-chain', group: 'duel', source: 'combat', title: '1v1 攻防因果链与双方有效应对', slot: 'action', when: duelCondition,
    quote: '零魔物、零第三者；不做能量对顶、武器互推或迎面流光硬撞。允许即时格挡后滑开或卸力。交锋链为击中→格挡→卸力→闪避→反打。',
    text: '已明确为1v1时，围绕现有两名角色写进攻、格挡后卸力、侧移闪避与反打，使双方有有效动作和后果。避免长时间站桩互推；接触点、受力方向与位移相连。两人身份和结局以原剧情为准，不擅自替换成师姐、小师妹，不引入魔潮或第三名角色。' },
  { key: 'duel-combos', group: 'duel', source: 'combat', title: '连击计数、技能层次与反制', slot: 'action', when: duelCondition,
    quote: '关键连击写清动作组成、计数和对手应对，如三连斩、六拍空中攻防、八拍贴身互换、十二拍交锋，计数要对得上动作。',
    text: '连击名和动作数对应，例如三连斩拆为横切、回身反切、下压斩，并逐次交代对方闪避、卸力或受击。使用已有技能名并展开实际作用；未授权设定扩写时不增造招式。普通连击、变招和收束按实际时长安排，资料中的每秒动作密度是创作意图，不是性能保证。' },
  { key: 'duel-space', group: 'duel', source: 'combat', title: '空中连段与垂直空间衔接', slot: 'action', when: duelCondition,
    quote: '必须有空中连段、垂直互换、环境借力、俯冲落地续招，瞬移起点留影、连接光迹、终点凝实接攻击。',
    text: '对允许腾空或瞬移的动作设定，交代借力点、离地轨迹、空中攻防、俯冲落点和着地后续招。已有瞬移能力时标清起点、连接轨迹、终点凝实与下一击。写实角色没有这些能力时只用可行的步法和环境支撑，不从词库凭空添加飞行或瞬移。' },
  { key: 'duel-impact', group: 'duel', source: 'combat', title: '重击反馈五项与受力连续', slot: 'action', when: { all: [duelCondition, cgCondition] },
    quote: '普通命中至少体现打击感五件套的三项；关键破防、重击和大范围清场五项全写：亮度骤增＋PUSH急推/震屏＋冲击波环＋受击方猛飞或惯性滑退＋粒子火花。',
    text: '国风CG夸张重击可组合接触亮度短升、PUSH急推或震镜、冲击波环、受击方沿受力方向滑退、接触处粒子火花。先明确武器接触再给反馈；碎片沿重力弧线落地反弹，布料随身体加减速摆动，脚与地面有接触阴影。效果规模服从场景，不以特效遮没人物面部或接触点。' },
  { key: 'duel-cameras', group: 'duel', source: 'combat', title: '动作镜头代码与物理方向', slot: 'camera', when: duelCondition,
    quote: '保留FS、MS、MCU、CU、Wide及景别转换，不能全部译成泛称而丢掉代码。保留TRACK、WHIP、ORBIT、PUSH、PULL、FPV，代码之后写中文规格、目标和方向。',
    text: '在自由动作提示词中保留所需景别与运镜代码，并写中文目标、方向和高度：MS·TRACK低机位沿侧方追踪步法；FS→MCU·PUSH朝接触点推进；MS·WHIP沿角色脱出方向甩镜。ORBIT须有实际空间，不机械安排每镜360°；已有分镜协议则将规格写进其运镜字段。' },
  { key: 'duel-timing', group: 'duel', source: 'combat', title: '逐秒打斗格式、定格例外与结局', slot: 'structure', when: duelCondition,
    quote: '30秒写30个逐秒行，不改成表格或多秒镜头块。每行格式：\n1 t0-1s｜MS·TRACK贴地｜角色动作与连击计数；对方攻防；技能/命中/环境反馈。\n末镜胜负清楚、败者完整且清醒，以护膜破散、滑退、武器脱手或半跪呈败势，绝无物理杀死；',
    text: '只有用户采用此打斗模板时才按逐秒行组织，实际时长T决定行数；30秒示例不变成模型时长参数。无慢镜头、无顿帧仅作用于该快节奏风格。若允许最后0.4秒定格，窗口为T-0.4至T，不能硬搬29.6秒。切磋题材可用滑退、脱手或半跪表达败势；谁获胜、是否非致命与是否留悬念均服从原剧情。' },
  { key: 'crowd-cadence', group: 'crowd', source: 'combat', title: '1vN 大招节奏按实际时长分段', slot: 'structure', when: crowdCondition,
    quote: '用户指定时长和大招间隔时据此调整分段；例如30秒每5秒一大招应为6段，不强制套默认10段。',
    text: '只在明确的割草或1vN场景采用技能段。按总时长和指定间隔划分，30秒每3秒为10段，每5秒为6段；不是一律十招。每段描述已知技能发动、蔓延、命中、清理当前区域与余波，普通连击和小技能填补换位。0帧瞬发表示段首立刻启动，不是跳过接触与反馈的因果。' },
  { key: 'crowd-traces', group: 'crowd', source: 'combat', title: '前招留痕成为下一招的空间依据', slot: 'action', when: crowdCondition,
    quote: '留痕：本招痕迹\n前招痕迹成为落点/发动平台。\n0帧发动。\n巨型技能展开并覆盖全屏。\n击溃成片魔潮并扫清当前区域。',
    text: '一段留下的裂隙、碎石、落点或余波在后续段落持续存在；下一招借用已成立的地形或落点，不能任意重置场景。主角突入、攻击、脱出后从另一侧折返，水平换位与允许的垂直动作连续。大范围效果落实到已知空间尺度，不能只写“满屏震撼”。' },
  { key: 'crowd-counter', group: 'crowd', source: 'combat', title: '群体反扑、闪避和补位的可追踪因果', slot: 'action', when: crowdCondition,
    quote: '每段都落实魔物补位与反扑、主角闪避、敌方攻击反向清屏。大招清空当前区域后外围补入，最后一招清空本波全部魔物；已倒残骸不复活，新群从画外进入。',
    text: '保留群体敌人的具体反扑方向和攻击落点，主角闪避后再交代敌方攻击误伤周围同伴的路径，不能无接触凭空消失。补位敌人从画外或已建立通道进入，已倒残骸不复活。末段是否清空本波由剧情决定，不把词库示例强加为新结局。' },
  { key: 'crowd-camera', group: 'crowd', source: 'combat', title: '割草场面的尺度和连续运镜', slot: 'camera', when: crowdCondition,
    quote: '运镜九字诀完整：远景定场、低机位跟、贴地动、环绕错位、甩镜追、特写打、震动停、后拉开、尾帧续。“震动停”只指震镜，不暂停画面。CU仅爆核、总计≤10%。',
    text: '用Wide或FS建立群体与技能覆盖范围，再以MS·TRACK低机位追踪突入、WHIP接反向换位、PULL展示余波。环绕、俯冲、急升由动作空间决定，不把人物拉成无法辨识的小点。按该风格CU仅短暂显示爆能核心、累计不超过片长10%；“震动停”指震镜而不是暂停，尾帧连接下一段留痕。' },
  { key: 'cg-style', group: 'crowd', source: 'combat', title: '国风 CG 技术词作为美术参考', slot: 'visual', stages: ['storyboard', 'image_prompt', 'video_prompt'], when: cgCondition,
    quote: '画质保留UE5.4 Path Tracing、Lumen全局光照、Nanite、PBR物理材质、ACES、8K、HDR、60fps、高帧流畅无拖影，以及Chaos physics destruction、realistic rigid-body debris with gravity arcs、cloth simulation、volumetric lighting、godrays、contact shadows、physically-based rendering、ray-traced reflections。',
    text: '任务已选择国风CG时，可用PBR材质、体积光、接触阴影、次表面散射、反射与轻度胶片颗粒描述外观。UE5.4 Path Tracing、Lumen、Nanite、Chaos等在此仅是风格参考，不能声称视频模型真的运行这些引擎；8K、60fps也不能覆盖实际输出参数。技能发光染亮附近环境，能量颜色归属角色既有设定，不一律套60/25/15的特效配比。' },
  { key: 'combat-assets', group: 'duel', source: 'combat', title: '外部作者资产和范例不继承到新任务', slot: 'visual', stages: ['storyboard', 'image_prompt', 'video_prompt'],
    quote: '下文中的本机绝对路径是原作者的资产位置，图片本身没有嵌入本文件。换到其他设备或agent时，应将用户提供的图片映射到当地可读取文件或真实附件编号：3D女主／师姐对应寒烬，小师妹对应青莲剑。',
    text: '原作者的Mac路径、寒烬与青莲剑只是其资产说明，不代表当前任务已有这些图片，也不锁定新故事角色或武器。使用真实绑定素材；缺失则标资产待补。不能伪造附件编号、下载地址或已生成/已上传状态。来源要求MJ资产不构成自动联网、付费生成或下载授权。' },
]

const voiceRows = [
  ['anger', '愤怒', '拔高/压低（冷怒）', '按已有表演选择提高音量或压低声音，咬字加重；在关键短语间短停，不同时要求高喊与低声。'],
  ['sadness', '难过', '发虚/发轻', '声音放轻，语速较慢，短语之间留停顿，句尾减轻。'],
  ['joy', '开心', '变亮', '声音较明亮，语速略快，尾音略上扬；保持原说话者音色。'],
  ['nervous', '紧张', '呼吸浅，断断续续', '音量放轻，呼吸变浅，语速放慢，分短语说完。'],
  ['proud', '得意', '尾音拖长', '声音明亮，语速中等偏慢，最后音节略延长。'],
  ['fear', '恐惧', '声音发颤', '声音轻且略颤；按情境选择急促短句或缓慢断续，不同时要求极快与极慢。'],
  ['pleading', '哀求', '尾音上扬，带哭腔', '音量压低，语速放慢，气息断续，句末轻微上扬。'],
  ['indifferent', '冷漠', '无起伏，无情绪', '音量稳定，语速中等，音高变化较小，句尾平收；不写无法执行的“没有情绪”。'],
  ['sarcastic', '嘲讽', '亮但不高', '音量适中，语速偏慢，选定尾音略拖长后上扬。'],
  ['breakdown', '崩溃', '从压低到骤然拔高', '先压低音量、放慢语速，在剧情已有转折处提高音量，呼气断续；保持台词原文。'],
] as const
for (const [key, title, quote, text] of voiceRows) seedMethods.push({ key: `voice-${key}`, group: 'voice', source: 'emotion', title: `${title}：发声方式参考`, quote, text: `${text} 仅调整已有对白的发声说明，不改变台词字词与标点，不新增角色声音。`, slot: 'sound', when: dialogueCondition })
