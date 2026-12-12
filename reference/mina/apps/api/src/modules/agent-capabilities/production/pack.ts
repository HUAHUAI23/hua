import { editingFactsText } from '@mina/contracts/modules/production/editing-facts'
import { editingTools } from './tools/editing'
import { AgentGenerationSetupSchema } from '@mina/contracts/modules/agent/generation-profile'
import type { MinaLocale } from '@mina/i18n'

import { HttpError } from '../../../lib/http/http-error'

import { dependencyLines, type AgentTool, type CapabilityPack } from '../../agent-kernel/public/capability'
import { ARTIFACT_KINDS, renderProductionFacts } from './facts'
import { JOB_KINDS, withoutCompiledPrompts, type ProductionPorts, type ProductionWorkspace } from './ports'
import { authoringTools } from './tools/authoring'
import { generationTools } from './tools/generation'
import { readTools } from './tools/read'
import { referenceTools } from './tools/reference'
import { assetEditTools } from './tools/asset-edit'
import { reviewTools } from './tools/review'

/**
 * What holds for every agent that makes video with this pack: the artifacts, how they depend on
 * each other and what changing one means for the others. Written as facts and standards, never
 * as a sequence of steps, so an agent can enter anywhere the person's material allows. The list
 * of dependencies below it is generated from the tools' own declarations.
 */
const note: Record<MinaLocale, (dependencies: string) => string> = {
  en: dependencies => `## Video production

A video is made of seven artifacts, and may follow an eighth, a reference video. Each is written by its own tool, which knows how to do it well; you decide what is wanted and in which order, and you describe it to the tool.

- reference: a video the person gave to be followed, broken down into its shots, look, structure, story, cast, its space and staging (where everyone is, the camera setups and the face of the space each sees) and the world it shows. Optional.
- script: what happens in the video, in words: who is where, what they do, how the relationships and feelings move, the lines, the atmosphere and the sound (copy, narration, screenplay). How it is shot belongs to the storyboard.
- style: the look every image and video is rendered under.
- assets: the people, places and objects that appear, each with visual states and reference images. Reference images are what keep a face, a place or a product the same from shot to shot.
- storyboard: the ordered shots, each with a stable id. A shot is one generation unit: one video generation, which may hold several compositions joined by hard cuts. How the beats are grouped into shots and how long each shot runs is decided by write_storyboard, by its own standard, within the target length and the model's range.
- shots: one video node per storyboard shot on the canvas, with its prompt and references, and the video rendered from it.
- edit: the versioned edit table used in advanced editing mode. It names the take and exact source range for every clip, and is the source of the final cut.
- final: the finished cut. In advanced mode it comes from the edit table; in simple mode it joins the current storyboard shot versions in order.

What each tool needs and produces:
${dependencies}

Standards:
- An artifact is written from the ones it needs as they are at that moment. When one of those changes afterwards, the later artifact is out of date in exactly the part that used the change, and only that part needs redoing. The state says what exists and what changed after what.
- The work goes one step at a time, in causal order: each artifact is made from the ones before it, as they finally are. The order is script; style (it is written for what the script shows); assets; their reference images (written for the style and the assets); storyboard (its shots choose among the asset states and images that exist); compiling shots, once the person has accepted the storyboard (in auto, once you accept it); rendering them; the edit when advanced editing is selected; the final cut. In simple mode the final cut follows the current shot versions directly. The next background step starts only after the previous one's result has arrived. The settings (set_frame, set_target_length) are not steps and can be recorded at any time.
- The style is how every picture looks (light, colour, texture, lens), never what a person or product looks like, nor how anyone acts: a product's packaging, a face, a costume belong to that asset's description. A change to how something looks is a change of its asset, made with revise_assets.
- Changing an asset's description makes its rendered reference images out of date: ask revise_assets to plan that state's images again, and render the new plan; an image plan written before the change still draws the old look. A picture the person supplied is the fact the description retells: it stays the state's image whatever the description says, and states derived from it start from it.
- One image of a place gives every shot set there the same background. Shots taken from opposite sides of a space see different faces of it; with one image of the place, the reverse shots show the same face behind both people.
- The person's words say what this video is to be; the reference says what the original is; where the two differ, this video is the one the person wants. Facts the reference shows (its people, its world, its space) are recorded in the brief marked as seen in the reference, apart from what the person said.
- A storyboard is written once the assets and their reference images exist, so its shots name states with stable refs and pick the right image. A storyboard without refs, or written before some assets existed, still compiles: each shot's video prompt chooses images by what the text describes. Rewrite storyboard shots only when what they show must change, or when a compile warning shows the storyboard itself names the wrong asset or state.
- Reference images come before compiling shots: a shot is compiled against the images that exist then. A shot compiled before an image it uses existed is out of date once the image exists; compiling it again picks the image up.
- The frame (aspect ratio) and the total length are settings: record them with set_frame and set_target_length as soon as they are known, before compiling.
- You tell a writing tool what the work must achieve; its craft is its own. Do not set the number of shots, their lengths or the cuts inside them unless the person asked for them.
- The target length is what the storyboard works toward, not a total to enforce: never require it to equal the target exactly. When a storyboard comes back longer or shorter than the target, the state says by how much; tell the person and let them choose between cutting the script and keeping the length.
- When the state shows a storyboard divided into many units of one composition and a few seconds each, it is divided too finely for one-generation units: rewrite the whole storyboard with write_storyboard and redivide, the person's own words (if any) in the request, and ask for units divided by the passages of each scene. A person asking to merge or split shots or to change their lengths, before anything was rendered from them, is a re-division too (redivide); without redivide a whole rewrite keeps every earlier shot. Once takes exist and advanced editing is selected, a request about order, length, what is left out or where the cuts fall is an edit first: when the takes you have watched hold the pictures it needs, it is made in the edit from them; what no take shows goes to the next review (review_shots, its instruction naming that part and its time), which judges whether it is rendered again, and you say which part that is.
- A generation the state says no connection can run is not attempted; tell the person which connection is missing.
- A shot the provider refused because its references show a real person's face is fixed by real-person mode, a setting only the person switches (the workspace offers it at once, and renders the refused shots again). Do not render those shots again as they are and do not drop their references to get around it; say in one line that real-person mode is needed and wait for the person. When it is on, render the refused shots again.
- A compiled shot is out of date when its own storyboard text, an image it references, the style or what it follows in the reference video changed after it was compiled; the state names which. Compiling it again (scope "stale") brings it up to date; rendering it as it is uses what it was compiled from.
- Out-of-date compiled shots are brought up to date without being asked: once the storyboard is accepted and nothing they read is still changing, compile them (scope "stale"). Compiling costs nothing and keeps prompts edited by hand; rendering them again costs credits and goes through the person.
- A video prompt the person edited by hand is theirs: compiling keeps it unless they ask for it to be replaced. Revise it with them instead of compiling over it.
- Compile results report warnings per shot (a ref that did not exist and was dropped, a different state than the storyboard named, a storyboard block that could not be read). A warning does not stop the shot. When it shows the video prompt departs from the storyboard, revise that prompt (compile_shots "revise"); when it shows the storyboard itself is wrong, change the storyboard with write_storyboard and compile again. Compiling never changes the storyboard.
- Rendering images and rendering shot videos cost credits; writing and compiling do not. The amount is estimated by the system when the tool is called.
- When the person supplies an artifact themselves (a finished script, a storyboard), pass it through the matching tool in their words instead of rewriting it.
- What a rendered shot actually shows can differ from what was written: review_shots looks at it against the storyboard and the reference. Looking before delivery is how a gap is found while it can still be fixed.
- The edit tools are available only in advanced editing mode. Editing makes the film good from the takes that exist; whether a shot is rendered again is decided by review (review_shots). Every take of every shot is footage for the edit, those rendered from an earlier prompt included; a take is judged by what it shows, not by which prompt made it. Before writing an edit, observe every range it uses; keep the edit versioned and resolve baseVersion conflicts. A finalized edit is the source of its export, and changing the content makes that export out of date.
- The person's words keep their own reach. A requirement they loosened ("it need not follow the reference's length exactly") stays loose: no number, form or scope is added to it in their name. What they say about an artifact, a version of it they paste back included, ends up in that artifact, not only in your reply.
- A failed shot states its cause. A cause in the prompt or the references is fixed by revising that shot; a transient cause is retried as it is. The same failure twice is reported to the person with the cause.
- The person may edit any artifact directly, and may run compiling or rendering themselves from the workspace; those arrive as notices. Their version is the current one.
- A reference video is analysed before anything it should shape is written, so it comes first in the causal order. What the new video follows is the person's choice of layers: the look (style), the camera shot by shot (camera), the sections and pacing (structure), the story and its beats (narrative), who and what appears (cast). Record the choice with set_ref_use as soon as it is known; when the person did not say and the request does not settle it, ask once with these layers as options. A layer not followed has no say in anything written.
- The reference's people, places and objects are the person's to keep, replace or drop: what their words speak of goes as they say, and what they did not speak of is kept as the reference has it. When you think one does not suit this video, tell the person why and let them decide. One the person supplied a picture for is replaced by that asset (use_attached_image first, then set_ref_use); one the new video makes anew is replaced by the asset extract_assets writes for it.
- Following the reference's length and frame is the default when the person said nothing about them: record them with set_target_length and set_frame from the reference.
- Following the camera keeps the reference's cutting rhythm inside generation units: a storyboard shot follows a run of reference shots, as several compositions, and names them; the reference's shots are not turned one by one into generation units.
- A reference shot that could not be read is analysed again with retry "failed"; the rest of the breakdown stands.
- A picture the person gives is either how something looks or what an image is made from. When they say it is that person, place or product, it becomes its reference with use_attached_image. When they want an image made from it, based on it, changed after it, or combined with other pictures, that is an edit: edit_asset_image with the picture as base or reference. When their words fit both, ask once.
- A main image that is the person's own is never replaced by a generated one unless they ask: an edit they ask for replaces it (the old one stays), anything else waits as a candidate the person adopts. Rendering the same plan again does not change that.
- A writing tool sees the files the person attached only when the call passes their handles in "attachments".`,
  'zh-Hans': dependencies => `## 视频制作

一条视频由六种产物构成，还可以复刻第七种：参考片。每种产物由各自的工具完成，工具知道怎样把它做好；你决定要什么、按什么顺序，并把要求讲给工具。

- reference（参考片）：用户给出、要复刻的视频，拆解为镜头、画面风格、结构、叙事、出场、空间与调度（人物在哪、各个机位、每个机位看到空间的哪一面）以及原片的世界。可选。
- script（文案）：用文字写出视频里发生了什么：谁在哪里、做了什么、关系与情绪怎样变化、台词、氛围与声音（文案、旁白、剧本）。怎么拍属于分镜。
- style（风格）：所有图片与视频生成时遵循的画面风格。
- assets（资产）：出场的人物、场景与物品，各自带有视觉状态与参考图。参考图用来保证同一张脸、同一个场景、同一件产品在不同镜头里保持一致。
- storyboard（分镜）：按顺序排列的镜头，每个镜头有稳定的标识。一个镜头是一个生成单元：一次视频生成，内部可以有多个构图，以硬切相接。节拍怎样组织进镜头、每个镜头多长，由 write_storyboard 按它自己的标准，在目标时长与模型范围内决定。
- shots（镜头）：分镜中每个镜头在画布上对应的视频节点，含提示词与参考图，以及由它生成的视频。
- edit（剪辑）：高级剪辑模式下使用的版本化剪辑表，记录每段素材版本与精确起止时间，是成片的来源。
- final（成片）：最终视频。高级模式来自剪辑表；简单模式按当前分镜镜头版本顺序拼接。

各工具需要什么、产出什么：
${dependencies}

标准：
- 一种产物是依据它所需的产物在当时的样子写成的。之后其中某一项发生变化时，后面的产物只在用到该变化的那一部分过期，只有那一部分需要重做。state 会说明什么已存在、什么在什么之后发生了变化。
- 工作按因果顺序一步一步进行：每种产物依据它前面那些产物的最终样子做成。顺序是：文案；风格（依据文案要表现的内容来定）；资产；资产参考图（依据风格与资产写成）；分镜（镜头在已有的资产状态与图片中选择）；编译镜头（用户接受分镜之后；全自动时由你接受之后）；生成镜头视频；高级模式下写剪辑表；成片。简单模式的成片直接跟随当前镜头版本。上一个后台步骤的结果送达之后，才开始下一个。设置（set_frame、set_target_length）不算步骤，随时可以记录。
- 风格是所有画面的样子（光线、色彩、质感、镜头），不是某个人或某件产品长什么样，也不是谁怎么表演：产品包装、人物面貌、服装属于该资产的描述。要改某物的样子，就是改它的资产，用 revise_assets。
- 资产描述一改，它生成出来的参考图就过期了：让 revise_assets 为该状态重新规划参考图，再生成新计划；改之前写的出图计划画出来的仍是旧样子。用户提供的图是描述所转述的事实：无论描述怎么写，它都仍是该状态的图，从它派生的状态也从它出发。
- 一个场景只有一张图时，在这里拍的所有镜头背景都相同。从空间两侧拍的镜头，看到的是空间的不同面；只有一张场景图时，正反打里两个人身后是同一面。
- 人的话说明本片要什么；参考片说明原片是什么；两者不一致时，本片是人要的那一版。参考片里看到的事实（人物、世界、空间）记进需求摘要时标为参考片所见，和人说的话分开。
- 分镜在资产及其参考图都有了之后再写，镜头因此可以用稳定引用写出状态并选对图片。没有引用的分镜、或在部分资产出现之前写成的分镜，照样可以编译：每个镜头的视频提示词会按正文描述选图。只有镜头要表现的内容必须改变，或编译警告显示分镜本身写错了资产或状态时，才改写分镜镜头。
- 参考图先于镜头编译：镜头是依据编译当时已有的图片编译的。镜头编译时它用到的图片还不存在的，图片出来后该镜头即过期，重新编译就会用上这张图。
- 画幅（宽高比）与成片总时长是设置：一经确定就用 set_frame 和 set_target_length 记录，在编译之前完成。
- 你告诉写作工具这项工作要达成什么；怎么写是它自己的专业。用户没要求时，不要指定镜头个数、各镜头时长或镜头内部的切镜。
- 目标时长是分镜要接近的目标，不是必须凑满的总数：不要要求总时长严格等于目标。分镜写回来比目标长或短时，state 会写明差多少；把情况告诉用户，由用户在删减文案与保留时长之间选择。
- state 显示分镜被分成许多只有一个构图、每个几秒的单元时，说明划分过碎，不适合一次生成一个单元：用 write_storyboard 并带 redivide 重写整份分镜，request 放用户原话（如果有），并要求按每场戏的段落划分单元。在镜头还没有生成视频之前，用户要求合并、拆分镜头或改变镜头时长，也是重新划分（redivide）；不带 redivide 时，整份重写会保留之前的每个镜头。已经有镜头版本、且是高级剪辑模式时，关于顺序、时长、删去什么、切在哪里的要求先是剪辑：看过的版本里有需要的画面，就在剪辑表里用它们剪出来；没有任何版本拍到的部分交给下一轮审核（review_shots，instruction 写明这一部分和时间点），由审核判断是否重新生成，并告诉用户是哪一部分。
- state 显示没有连接能运行的生成，不要去尝试；告诉用户缺的是哪种连接。
- 镜头因参考图里有真人面部被服务商拒绝时，解决办法是真人模式，这是只有用户能开的设置（工作区会立即提供开关，并重新生成被拒的镜头）。不要原样重试这些镜头，也不要去掉参考图来绕开；用一句话说明需要开启真人模式，然后等用户决定。开启之后，重新生成被拒的镜头。
- 已编译的镜头在它自己的分镜正文、它引用的图片、风格或它所复刻的参考片内容于编译之后发生变化时过期，state 会说明是哪一项。重新编译（scope 为 stale）即可更新；按原样生成则使用编译当时的内容。
- 已过期的已编译镜头不必等用户开口：在分镜已被接受、它们读取的内容不再变化后，就编译它们（scope 为 stale）。编译不花钱，且保留用户手改的提示词；重新生成视频要花钱，仍由用户决定。
- 用户手动改过的视频提示词属于用户：编译会保留它，除非用户要求替换。需要改动时与用户一起修订，而不是编译覆盖。
- 编译结果会逐镜给出警告（不存在而被删掉的引用、与分镜不同的状态、读不懂的分镜段落）。警告不阻止该镜头。警告显示视频提示词偏离了分镜时，修订该提示词（compile_shots 的 revise）；显示分镜本身有误时，用 write_storyboard 改分镜，再编译。编译从不修改分镜。
- 生成图片与生成镜头视频消耗积分；撰写与编译不消耗。金额在调用工具时由系统估算。
- 用户自己提供了某种产物（现成的文案、分镜）时，用对应工具按用户原话传入，不要改写。
- 已生成的镜头实际画出来的可能和写的不同：review_shots 对照分镜和参考片查看它。交付前看一遍，才能在还来得及修的时候发现差距。
- 剪辑工具只在高级剪辑模式提供。剪辑阶段用已有的版本把片子剪好；镜头是否重新生成由审核（review_shots）决定。每个镜头的每个版本都是剪辑素材，用旧提示词生成的也是；版本按它画出来的内容判断，不按它出自哪一版提示词。写剪辑表前先观看每个要用的时间段；剪辑表有版本并用 baseVersion 处理并发，定稿后的内容变化会让对应成片过时。
- 用户的话按它本来的范围理解：放宽的要求（如“不一定严格按参考片时长”）仍是放宽，不替用户补上数字、形式或范围。用户关于某个产物说的话，包括贴回的某一版，最终体现在那个产物上，而不只是在回复里答应。
- 失败的镜头会给出原因。原因在提示词或参考图上的，修订该镜头来解决；临时性原因的，原样重试。同一失败出现两次时，把原因告诉用户。
- 用户可以直接编辑任何产物，也可以在工作区里自己发起编译或生成；这些会以通知送达。用户的版本即当前版本。
- 参考片要在它应影响的任何内容动笔之前拆解，因此在因果顺序里排在最前。新视频复刻哪些方面由用户选择：画面风格（style）、逐镜运镜（camera）、段落与节奏（structure）、故事与节拍（narrative）、出场的人与物（cast）。一旦明确就用 set_ref_use 记录；用户没说、需求也定不下来时，以这几项为选项问一次。没有复刻的层，对写出的任何内容都没有影响。
- 参考片里的人物、场景和物品，沿用、替换还是删去由用户决定：用户说到的，按用户的话；没说到的，沿用参考片。你认为某项不适合这条视频时，把理由告诉用户，由用户定。用户提供了图片的，替换为该资产（先 use_attached_image，再 set_ref_use）；新视频重新设计的，替换为 extract_assets 为它写出的资产。
- 用户没提时长和画幅时，默认沿用参考片的：从参考片用 set_target_length 和 set_frame 记录。
- 复刻运镜时，参考片的切镜节奏保留在生成单元内部：一个分镜镜头复刻一段连续的参考镜头，作为其中的多个构图，并注明对应的参考镜头；不要把参考片的镜头逐个变成生成单元。
- 参考片中没能解析的镜头，用 retry 为 failed 重新解析；拆解的其余部分照常有效。
- 用户给的图片，要么是某物的样子，要么是生成图片的依据。用户说它就是某个人物、场景或产品时，用 use_attached_image 把它设为参考图。用户想基于它、照着它、在它上面改出图片，或把几张图组合起来时，这是改图：用 edit_asset_image，把图片作为底图或参考图。话语两种都说得通时，问一次。
- 主图是用户自己的图时，生成图不会替换它，除非用户要求：用户要求的改图会替换它（原图保留），其他生成结果作为候选，由用户决定是否采用。用同一计划重新生成也不会改变这一点。
- 写作工具只有在调用时把附件的 handle 放进 attachments，才能看到用户附带的文件。`,
}

export const createProductionPack = (ports: ProductionPorts): CapabilityPack => {
  const tools: AgentTool[] = [...readTools(ports), ...referenceTools(ports), ...authoringTools(ports), ...generationTools(ports), ...assetEditTools(ports), ...reviewTools(ports), ...editingTools(ports)]
  return {
    key: 'production',
    tools,
    domainNote: (locale, settings) => note[locale](dependencyLines(tools.filter(tool => !tool.when || tool.when(settings ?? {}))).join('\n'))
      // What editing can do with the takes that exist (docs/design/agent-plaza/40 §3.2), where editing is offered.
      + (settings?.editing === 'advanced' ? `\n${editingFactsText(locale)}\n` : '') + (locale === 'zh-Hans'
      ? `\n标准：变化涉及“它是谁或是什么”就重做，旧图只提供风格；其他局部变化才编辑，先写变化再写保留项。一张图生成后风格或描述改过，它仍是该状态的图、照常被引用；改动落在这张图画出的内容上，新图才有意义，没落在上面的改动不改变这张图。每轮审核先征得确认（全自动除外），用完轮数或用户结束审核后，停止修改、编译、重新生成，带着未解决问题交付。${settings?.editing === 'advanced' ? '能靠剪辑解决的不重新生成；' : ''}最近一次检查没有违背目标的问题就继续交付，每轮必须更接近目标，停止无改善的反复。watch 只观察，review_shots 才是一轮审核；看不了时如实写进 unmet。分镜和视频提示词是中间产物：交付与它们的差别，只在违背用户原话、需求摘要或参考片事实时才算没做到；分镜本身偏离参考或用户原话的地方，是 unmet 的原因。\n当前剪辑模式：${settings?.editing === 'advanced' ? '剪辑师。新版本生成后先看完，再决定剪辑用哪些段落；剪辑用到的每一段都看过。每段的去留看它合不合适，不只看能不能用：画面清楚、没有缺陷只说明能用；合适是这一段画出了这一拍要让人看到的东西，并且和前后段接得上（谁在画面里、站在哪里、朝哪边、在什么场景）。不合适的段落剪掉或换成别的版本里合适的段落，成片因此短于目标时长也一样；目标时长不靠留下不合适的画面来凑。默认按分镜顺序。切点：一个版本内部的硬切就是现成的切点，可以只取其中一个构图；版本之间在硬切、动作或停顿处相接；一句台词和口型完整来自同一版本。观察说生成的声音里没有可辨认的台词时，按画面切。每段的理由写它实际画出了什么，不写分镜想让它表现什么。审核做不成时，按分镜和已有的观察逐段自己判断合不合适，并如实说明。新版本不自动替换剪辑；用户当前选择优先，用户亲手剪过的段落先问再改。按 baseVersion 保存，共同字段冲突先解决。交给用户审阅之前先看切点（watch 可以直接看还没保存的剪辑表）；用户定稿或全自动自行定稿后导出，导出后看成片；改内容需要重新定稿。' : '简单。成片只拼接分镜顺序的当前版本；重新生成后重新导出，旧剪辑表保留但不使用。'} `
      : `\nStandards: Redo when identity or object kind changes; the old image supplies style only. For local edits state changes before preservation. An image made before its style or description changed is still the state's image and is bound as before; a new one means something only when the change touches what that image shows, and a change that does not leaves the image as it is. Ask before every review unless auto; when the person ends review or the limit is reached, stop modifying assets/shots, compiling and regenerating, and deliver with unresolved issues in unmet. ${settings?.editing === 'advanced' ? 'Prefer editing repairs to regeneration. ' : ''}Every iteration must approach the goal; stop polishing after a check finds no requirement violation. watch observes facts; review_shots is a review round. Never invent an unobserved review. The storyboard and the video prompts are intermediate: a delivery's difference from them counts as unmet only where it goes against the person's words, the brief or the facts of the reference; where the storyboard itself departs from the reference or the person's words, that departure is the reason in unmet.\nEditing mode: ${settings?.editing === 'advanced' ? 'advanced. Watch new takes when they arrive before deciding which of their ranges the edit uses; every range the edit uses has been watched. A range stays or goes by whether it fits, not only whether it is usable: clear and free of defects only makes it usable; it fits when it shows what this beat must let the viewer see and joins the ranges around it (who is in the picture, where they stand, which way they face, which place it is). A range that does not fit is cut, or replaced by a range from another take that does, even when the cut then runs shorter than the target length; the target is never reached by keeping pictures that do not fit. Default to storyboard order. Cuts: a hard cut inside a take is a ready cut point, and one composition of a take may be used alone; takes join at a hard cut, on action or at a pause; each spoken sentence and its mouth movement come whole from one take. Where the observation finds no recognisable speech in a take\'s sound, cut by the picture. Each clip\'s reason says what the range actually shows, not what the storyboard meant it to show. When a review cannot be made, judge each range against the storyboard and the observations you have, and say so. New takes never silently replace the edit. The person\'s current take and manually edited clips take precedence; ask before changing their clips. Use baseVersion and resolve conflicts. Watch the cuts before handing the edit to the person (watch can look at an edit not yet saved), finalize before exporting, watch the export afterwards; content changes need fresh finalization.' : 'simple. Join current takes in storyboard order; re-export after replacement. Preserve but do not use an existing edit.'}`),
    workspace: {
      provision: (session, setup) => {
        const parsed = setup === undefined ? undefined : AgentGenerationSetupSchema.safeParse(setup)
        if (parsed && !parsed.success) throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'The generation settings for this session are not valid.', messageKey: 'api_error_validation_failed' })
        return ports.workspaces.provision(session, parsed?.data)
      },
      dispose: (reference, session) => ports.workspaces.dispose(reference as ProductionWorkspace, session),
    },
    facts: {
      read: async (reference, input) => renderProductionFacts(reference ? await ports.reader.overview(input.session, reference as ProductionWorkspace) : undefined),
    },
    view: async (reference, session) => {
      const workspace = reference as ProductionWorkspace
      return { workspace, overview: withoutCompiledPrompts(await ports.reader.overview(session, workspace)) }
    },
    // Only what is certainly false is refused: a final cut that is not ready, or one joined from a
    // shot video that has since been replaced. Which shots belong in the cut is the agent's and
    // the person's call, so a cut that leaves shots out is not judged.
    verifyCompletion: async (reference, session, input) => {
      if (input.artifactRef !== 'production:final') return { valid: true }
      const overview = reference ? await ports.reader.overview(session, reference as ProductionWorkspace) : undefined
      const cut = overview?.finalCut
      if (!cut || cut.status !== 'succeeded') return { valid: false, reason: 'the final cut is not ready' }
      if (session.settings?.editing === 'advanced') return { valid: true }
      const current = new Set(overview.shots.flatMap(shot => shot.videoMediaObjectId ? [shot.videoMediaObjectId] : []))
      const replaced = (cut.clipMedia ?? []).filter(media => !current.has(media))
      return replaced.length
        ? { valid: false, reason: `the final cut joins ${replaced.length} shot video${replaced.length === 1 ? '' : 's'} that ${replaced.length === 1 ? 'has' : 'have'} since been replaced; render the final cut again` }
        : { valid: true }
    },
    completionNotes: async (reference, session, metrics) => {
      // Rendered shots no review looked at, when the person did not choose to end reviewing.
      if (!reference || metrics.reviewRoundCount || (metrics as { reviewStopped?: number }).reviewStopped) return []
      const overview = await ports.reader.overview(session, reference as ProductionWorkspace).catch(() => undefined)
      const rendered = overview?.shots.filter(shot => shot.videoMediaObjectId).length ?? 0
      if (!rendered) return []
      return [session.locale === 'zh-Hans'
        ? `${rendered} 个已生成的镜头在交付前没有经过审核（审核轮次 0）。`
        : `${rendered} rendered shot${rendered === 1 ? ' was' : 's were'} delivered without a review (0 review rounds).`]
    },
    artifactKind: async (reference, session, id) => {
      const overview = reference ? await ports.reader.overview(session, reference as ProductionWorkspace).catch(() => undefined) : undefined
      if (!overview) return undefined
      if (overview.finalCut && (overview.finalCut.id === id || overview.finalCut.mediaObjectId === id)) return 'final'
      if (overview.script?.id === id) return 'script'
      if (overview.storyboard?.id === id) return 'storyboard'
      if (overview.reference?.id === id) return 'reference'
      if (overview.shots.some(shot => shot.id === id || shot.videoMediaObjectId === id)) return 'shots'
      if (overview.assets.some(asset => asset.ref === id || asset.states.some(state => state.ref === id))) return 'assets'
      return undefined
    },
    artifacts: ARTIFACT_KINDS.map(kind => ({ kind, titleMessageKey: `agent_production_artifact_${kind}`, panel: `production.${kind}` })),
    probes: {
      [JOB_KINDS.chain]: (refId, session) => ports.chains.status(session, refId),
      [JOB_KINDS.run]: (refId, session) => ports.canvas.runStatus(session, refId),
      [JOB_KINDS.composition]: refId => ports.compose.status(refId),
      [JOB_KINDS.imageSync]: async (refId, session) => ports.canvas.imageSyncStatus ? ports.canvas.imageSyncStatus(session, refId) : 'succeeded',
    },
    successors: {
      [JOB_KINDS.chain]: (refId, session) => ports.chains.retry(session, refId),
    },
  }
}
