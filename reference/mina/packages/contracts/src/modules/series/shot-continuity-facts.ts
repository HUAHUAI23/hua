type MinaLocale = 'en' | 'zh-Hans'

/**
 * Shot continuity (镜头接续, docs/design/agent-plaza/36, 40): a storyboard unit may continue an earlier
 * unit, rendered with that unit's last frame as its image 1; its body decides what that image is to it.
 *
 * What follows are facts — what happens under which condition — and the format the storyboard
 * uses to say it. They never say which units to continue: the model decides from them. Each chain
 * receives only the groups its own decision needs, and none of them when continuity is off.
 */

const zh = (locale: MinaLocale) => locale === 'zh-Hans'

/** Group 1: two units rendered on their own and placed end to end. */
const seamFacts = (locale: MinaLocale): string[] => zh(locale) ? [
  '每个单元从各自的开场画面开始生成：人物站位、与机位的距离、背景位置、光线方向、姿态与步态在每个单元里各自重新确定。',
  '接缝两侧是同一主体、同一景别，只有位置或姿态略有差别时，观众看到的是跳剪。',
  '接缝两侧景别、角度或机位明显不同时，观众把它看作一次有意的剪辑。',
  '同一场、时间连续的剪辑点上，观众核对两侧人物的左右关系、视线方向、运动方向、动作进行到的阶段、物件在谁手里、服装和环境上的痕迹、光线方向和环境声；其中一项对不上，观众就察觉到断开。',
  '分镜文字是生成之前写下的意图。每个单元实际生成出来的站位、物件、服装痕迹、光线和动作停在哪一步都与文字有偏差，没写到的部分由生成模型自己定。不接续时，下一单元只按文字和资产参考图生成，读不到上一单元实际生成出来的状态。',
  '接缝两侧的时间或空间变了时，观众把它看作转场。',
  '机位运动跨过接缝时，运动的速度、方向与机位所在的位置在接缝处重新开始，画面出现停顿或跳动。',
  '一个动作跨过接缝时，接缝后的动作可能重做一遍、跳过一段，或从静止重新起步。',
  '一句台词在中间被分开时，声音与口型在接缝处断开后重新起音。',
  '每个单元的环境声与音乐分别生成：接缝处的音量、音色与节奏会变化；两个单元的声音描述不同时，变化更明显。',
  '每个单元的曝光与色调分别生成：接缝处的亮度与色温可能跳变。',
] : [
  'Each unit is generated from its own opening frame: where people stand, their distance from the camera, the background, the direction of light, posture and gait are each settled anew in every unit.',
  'When both sides of a seam show the same subject at the same size and differ only slightly in position or posture, the audience sees a jump cut.',
  'When the size, angle or camera position clearly differs across a seam, the audience reads it as a deliberate cut.',
  'At a cut within one scene and continuous time, the audience checks both sides for people\'s left-right relation, the direction of looks, the direction of movement, how far an action has got, who holds which object, marks on clothes and surroundings, the direction of light and the ambience; when one of them does not match, the audience senses a break.',
  'The storyboard text is the intention, written before rendering. What each unit actually renders (where people stand, objects, marks on clothes, light, where an action stops) differs from the text, and what the text leaves out the video model settles on its own. Without continuing, the next unit renders from its text and the asset reference images only and cannot read the state the previous unit actually rendered.',
  'When time or place changes across a seam, the audience reads it as a transition.',
  'When a camera move crosses a seam, its speed, direction and the camera\'s position start over at the seam, and the picture stalls or jumps.',
  'When an action crosses a seam, after the seam it may be done again, skip a part, or restart from stillness.',
  'When a line of dialogue is split mid-way, voice and lips break at the seam and the line starts again.',
  'Ambience and music are generated per unit: level, timbre and rhythm change at the seam, more so when the two units describe their sound differently.',
  'Exposure and grade are generated per unit: brightness and colour temperature may jump at the seam.',
]

/** Group 2: a unit rendered from the previous unit's last frame as image 1, in reference mode. */
const continuationFacts = (locale: MinaLocale): string[] => zh(locale) ? [
  '上一单元结尾实际生成出来的状态，包括其中偏离文字的部分，作为图1进入本单元。',
  '图1起什么作用，由本单元正文怎么写它决定。正文把图1写成开场时，开场的构图、人物位置与光线与上一单元的结尾一致，接缝处画面上没有切点。正文把图1写成站位、物件、服装痕迹和光线的依据，并写出本单元自己的机位时，开场按正文的机位，接缝处是一次剪辑，人物的位置关系、物件、痕迹和光线取自图1。',
  '参考模式下“图1作为开场”不是逐像素锁定：开场与尾帧之间可能有小的偏差。',
  '上一单元结尾时动作进行到哪一步，本单元就从那一步接着往下；本单元正文写的动作从更早的阶段开始时，这段动作在接缝后重做一遍。',
  '尾帧是一张静止画面，不带运动的速度与方向，不带机位运动，也不带声音。',
  '正文把图1写成开场、又没有交代动作与机位运动在继续时，开场表现为重新起步、换方向，或机位从静止开始运动。',
  '正文把图1写成开场时，尾帧里的眨眼、半张的嘴、运动模糊、遮挡、人物半出画与脸的朝向，都成为本单元的开场状态。',
  '尾帧本身是生成出来的画面，它与资产形象之间的偏差作为输入进入本单元。',
  '同时提供资产参考图时，每一段都按参考图重新校正身份；尾帧已偏离参考图时，两者互相拉扯，接缝前后的脸可能变化。',
  '连续接续多段时，偏差、清晰度损失与色调偏移可能逐段累积。',
  '正文把图1写成开场时，本单元的第一帧约等于上一单元的最后一帧：两段直接拼接时，同一画面出现两次，播放时有一次停顿。',
  '声音仍按单元分别生成：接缝处听起来是否连续，取决于两个单元的声音描述是否一致。',
] : [
  'The state the previous unit actually rendered at its end, including where it departed from its text, enters this unit as image 1.',
  'What image 1 is to this unit is decided by how its body names it. When the body makes image 1 the opening, the opening composition, positions and light match the end of the previous unit, and the seam has no cut in the picture. When the body makes image 1 the source of where people stand, what they hold, the marks on their clothes and how the light falls, and writes this unit\'s own camera, the opening follows that camera, the seam is a cut, and people\'s relations, objects, marks and light come from image 1.',
  'In reference mode "image 1 is the opening" is not a pixel lock: the opening may differ slightly from the last frame.',
  'This unit takes an action up from where it had got at the end of the previous unit; when this unit\'s body starts the action from an earlier phase, that stretch of action is done again after the seam.',
  'The last frame is a still: it carries no speed or direction of movement, no camera move and no sound.',
  'When the body makes image 1 the opening and does not say that the action and the camera move go on, the opening shows a restart, a change of direction, or a camera that starts from rest.',
  'When the body makes image 1 the opening, a blink, a half-open mouth, motion blur, an occlusion, a person half out of frame and the way a face is turned in the last frame all become this unit\'s opening state.',
  'The last frame is itself generated: how far it has drifted from the asset\'s look enters this unit as input.',
  'With the asset reference images given as well, every unit is pulled back to their identity; when the last frame has already drifted from them, the two pull against each other and the face may change across the seam.',
  'Over several continued units, drift, loss of sharpness and shifts of grade may accumulate unit by unit.',
  'When the body makes image 1 the opening, this unit\'s first frame is close to the previous unit\'s last frame: joined directly, the same picture appears twice and playback stalls once.',
  'Sound is still generated per unit: whether the seam sounds continuous depends on whether the two units describe their sound alike.',
]

/** Group 3: continuing where the film cuts anyway. */
const cutPointFacts = (locale: MinaLocale): string[] => zh(locale) ? [
  '图1起什么作用，由本单元正文怎么写它决定。正文把图1写成开场时，开场就是上一单元结尾的构图。正文把图1写成站位、物件、服装痕迹和光线的依据，并写出本单元自己的机位时，开场按正文的机位，人物的位置关系、物件、痕迹和光线取自图1。',
  '时间或地点已经改变的单元，旧时空的姿态、光线与环境被带进新时空。',
  '正文把图1写成开场时，上一机位在轴线哪一侧、人物朝哪边，都带进反打的开场。',
] : [
  'What image 1 is to this unit is decided by how its body names it. When the body makes image 1 the opening, the opening is the composition the previous unit ended on. When the body makes image 1 the source of where people stand, what they hold, the marks on their clothes and how the light falls, and writes this unit\'s own camera, the opening follows that camera and people\'s relations, objects, marks and light come from image 1.',
  'A unit whose time or place has changed carries the old posture, light and surroundings into the new time and place.',
  'When the body makes image 1 the opening, the previous camera\'s side of the axis and the person\'s facing are carried into the reverse angle\'s opening.',
]

/** Group 4: what continuing costs in production. */
const productionFacts = (locale: MinaLocale): string[] => zh(locale) ? [
  '接续单元只能在上一单元的视频生成完成后开始生成。',
  '一串 N 段接续只能依次生成，总耗时是各段耗时之和。',
  '上一单元生成失败时，接在它后面的单元都开始不了。',
  '上一单元重新生成或换用另一个版本时，接在它后面的单元的图1随之改变，需要重新生成，积分与时间随之增加。',
  '上一单元里的问题（身份、光线、道具）进入接在它后面的所有单元。',
] : [
  'A continued unit can only start rendering once the previous unit\'s video has finished.',
  'A chain of N continued units renders one after another; the total time is the sum of each unit\'s time.',
  'When the previous unit fails to render, none of the units continuing it can start.',
  'When the previous unit is rendered again or another of its versions is chosen, image 1 of every unit continuing it changes and they need rendering again, at more credits and time.',
  'A problem in the previous unit (identity, light, a prop) enters every unit continuing it.',
]

/** Group 5: units and the model. */
const unitFacts = (locale: MinaLocale, maxSeconds?: number): string[] => zh(locale) ? [
  ...(maxSeconds ? [`当前视频模型单段最长 ${maxSeconds} 秒。`] : []),
  '一个不间断的镜头整个放在一个单元里时，这个镜头没有接缝。',
  '不间断的镜头比单段上限长时，至少分成“总长 ÷ 上限，向上取整”段，接缝数是段数减一。',
  '单元的文字里出现“切换”“快切”等说法时，模型在单元内部生成剪切。',
] : [
  ...(maxSeconds ? [`The current video model makes at most ${maxSeconds} seconds per unit.`] : []),
  'An unbroken take placed whole in one unit has no seam.',
  'An unbroken take longer than the unit limit needs at least ceil(length ÷ limit) units, and one seam fewer than that.',
  'Words such as "cut to" or "quick cuts" in a unit\'s text make the model cut inside the unit.',
]

/** Group 6: following a reference video. */
const referenceFacts = (locale: MinaLocale): string[] => zh(locale) ? [
  '参考分析里标着「接上一镜，无剪辑点」的边界，原片在此处没有剪辑。',
  '参考分析的分段是为分析切出的时间窗，不等于原片的剪辑点。',
] : [
  'A boundary the reference breakdown marks "continues the shot before" has no cut in the original.',
  'The reference breakdown\'s segments are time windows cut for analysis, not the original\'s cut points.',
]

const bullets = (lines: readonly string[]) => lines.map(line => `- ${line}`).join('\n')

/** When the video model takes no image, a continuation has nothing to open on (docs/design/agent-plaza/39). */
export const noImageInputFact = (locale: MinaLocale): string => zh(locale)
  ? '当前视频模型不接收图片：接续单元读不到被接续单元的最后一帧，按剪辑点生成。'
  : 'The current video model takes no image: a continuing unit cannot read the last frame of the unit it continues and renders as a cut.'

/**
 * When the video model reads image 1 only as the first frame (no reference mode): the body cannot make
 * it the basis of the state under another camera (docs/design/agent-plaza/40 §1).
 */
export const firstFrameContinuationFact = (locale: MinaLocale): string => zh(locale)
  ? '当前视频模型只把图1作为第一帧：接续单元的第一帧就是被接续单元的最后一帧；正文把图1写成站位、物件和光线的依据并另写机位时，开场仍是这一画面，再变到正文的机位。'
  : 'The current video model reads image 1 only as the first frame: a continuing unit\'s first frame is the last frame of the unit it continues; when the body makes image 1 the basis of the state and writes another camera, the opening is still that picture, which then changes to the body\'s camera.'

/** The storyboard's format for a continuation, said once where the facts are. */
const formatText = (locale: MinaLocale): string => zh(locale)
  ? '格式：接续上一单元的单元，在头部 `duration:` 之后、`---` 之前写一行 `接续: <被接续单元的 [sh_xxxx]>｜<依据>`；依据写这两个单元之间接续的理由。不写这一行的单元与前一单元之间是一个剪辑点，它读不到前一单元的任何画面。被接续的单元在本单元之前；它不是紧邻的前一单元时，中间的单元播完后，本单元从被接续单元最后一帧的状态接起。'
  : 'Format: a unit that continues an earlier one carries, after `duration:` and before `---`, the header line `continues: <the [sh_xxxx] it continues> | <basis>`; the basis says why the unit continues the other. A unit without that line meets the unit before it at a cut and reads none of its picture. The continued unit comes before this one; when it is not the unit right before, the units between play and then this unit takes up from the state of the continued unit\'s last frame.'

/** For writing.storyboard: the structure decision (where the film cuts and where it runs on). */
export const storyboardContinuityText = (locale: MinaLocale, input: { maxSeconds?: number | undefined; reference: boolean; takesImages?: boolean | undefined; firstFrameOnly?: boolean | undefined }): string => [
  zh(locale) ? '## 镜头接续（已开启）' : '## Shot continuity (on)',
  zh(locale)
    ? '一个单元可以接续它之前的单元：渲染时，被接续单元视频的最后一帧作为本单元的图1。接续单元能读到的只有被接续单元的最后一帧，其他单元的内容它读不到。'
    : 'A unit may continue an earlier unit: when it renders, the last frame of the continued unit\'s video is its image 1. That last frame is all a continuing unit can read of other units.',
  formatText(locale),
  zh(locale) ? '### 两个分别生成的单元首尾相接时' : '### Two units rendered on their own, end to end',
  bullets(seamFacts(locale)),
  zh(locale) ? '### 在剪辑点上接续时' : '### Continuing where the film cuts',
  bullets(cutPointFacts(locale)),
  zh(locale) ? '### 生产上' : '### In production',
  bullets(productionFacts(locale)),
  zh(locale) ? '### 单元与模型' : '### Units and the model',
  bullets([...unitFacts(locale, input.maxSeconds), ...(input.takesImages === false ? [noImageInputFact(locale)] : input.firstFrameOnly ? [firstFrameContinuationFact(locale)] : [])]),
  ...(input.reference ? [zh(locale) ? '### 参考片' : '### The reference', bullets(referenceFacts(locale))] : []),
].join('\n')

/** For production.storyboard_to_video: how one continued unit is written. */
export const continuationShotText = (locale: MinaLocale, input: { previousLabel: string; previousShotId: string; basis?: string | undefined; firstFrameOnly?: boolean | undefined }): string => [
  zh(locale) ? '## 本镜接续上一单元' : '## This shot continues an earlier unit',
  zh(locale)
    ? `本镜接续 ${input.previousLabel}（${input.previousShotId}）${input.basis ? `，分镜写的依据：${input.basis}` : ''}。渲染时它的视频最后一帧是本镜的图1，正文里用 @prev 指代这张图。`
    : `This shot continues ${input.previousLabel} (${input.previousShotId})${input.basis ? `; the storyboard's basis: ${input.basis}` : ''}. When it renders, that video's last frame is this shot's image 1; the body names that image @prev.`,
  bullets([...continuationFacts(locale), ...(input.firstFrameOnly ? [firstFrameContinuationFact(locale)] : [])]),
].join('\n')

/** For shots whose image 1 in the plan is a keyframe as well: the two openings meet. */
export const continuationKeyframeFact = (locale: MinaLocale): string => zh(locale)
  ? '正文把图1写成开场时，开场画面已由图1确定，本镜另有起幅关键帧时，两者都是开场画面；正文把图1写成状态依据时，开场是本镜的机位，起幅关键帧就是这个开场。'
  : 'When the body makes image 1 the opening, the opening is already set by image 1, and a keyframe in the same shot is a second opening frame; when the body makes image 1 the basis of the state, the opening is this shot\'s camera, and a keyframe is that opening.'

/** For review and watching: how a seam between two units is judged. */
export const seamReviewText = (locale: MinaLocale): string => {
  const seam = seamFacts(locale), continued = continuationFacts(locale)
  return [
    zh(locale) ? '## 接续接缝' : '## Continuation seams',
    zh(locale)
      ? '标着“接续”的镜头渲染时以上一镜视频的最后一帧为图1（@prev）。它编译后的提示词写着 @prev 是开场，还是站位、物件、痕迹和光线的依据。正文把 @prev 写成开场时，接缝的材料是上一镜的尾帧与本镜的首帧，接缝处画面上没有切点；正文另写本镜机位时，接缝是一次剪辑，材料是两侧的人物左右关系、视线、运动方向、动作阶段、物件、痕迹、光线和环境声。分镜写的依据也是材料。'
      : 'A shot marked as continuing rendered with the last frame of the previous shot\'s video as image 1 (@prev). Its compiled prompt says whether @prev is the opening, or the source of where people stand, what they hold, marks and light. When the body makes @prev the opening, the material of the seam is the previous shot\'s last frame and this shot\'s first frame, and the seam has no cut in the picture; when the body writes this shot\'s own camera, the seam is a cut, and its material is people\'s left-right relation, looks, direction of movement, phase of action, objects, marks, light and ambience on both sides. The storyboard\'s basis is material too.',
    // The jump cut, the deliberate cut, what the audience checks at a cut, a camera move across a seam;
    // and of the continued unit: no pixel lock, the opening state, drift from the asset, the pull, accumulation.
    bullets([seam[1]!, seam[2]!, seam[3]!, seam[6]!, continued[2]!, continued[6]!, continued[7]!, continued[8]!, continued[9]!]),
  ].join('\n')
}

/** For editing: what a continuation seam is in the timeline. */
export const seamEditFacts = (locale: MinaLocale): string[] => zh(locale) ? [
  '接续镜头编译后的提示词写着 @prev（上一镜的最后一帧）是开场，还是站位、物件、痕迹和光线的依据。',
  '正文把 @prev 写成开场时，接续镜头的第一帧约等于它所接续镜头的最后一帧：两段直接拼接时同一画面出现两次，播放时有一次停顿；接缝处画面上没有剪辑点。',
  '正文另写本镜机位时，接缝是一次剪辑：两侧机位不同，人物的位置关系、物件、痕迹和光线取自上一镜的最后一帧。',
  '声音按镜头分别生成，接缝处的声音是否连续取决于两段的声音。',
  '上一镜结尾是渐黑、闪白、空画面或模糊时，尾帧取自结尾之前的那一帧，接续镜头从那一帧的状态接着往下；上一镜在那一帧之后的画面不在接续镜头里，直接拼接时这段先播完，再接上接续镜头。',
] : [
  'A continuing shot\'s compiled prompt says whether @prev (the last frame of the shot it continues) is its opening, or the source of where people stand, what they hold, marks and light.',
  'When the body makes @prev the opening, the continuing shot\'s first frame is close to the last frame of the shot it continues: joined directly, the same picture appears twice and playback stalls once; the seam has no cut in the picture.',
  'When the body writes this shot\'s own camera, the seam is a cut: the cameras differ, and people\'s relations, objects, marks and light come from the previous shot\'s last frame.',
  'Sound is generated per shot; whether it runs on across the seam depends on the two shots\' sound.',
  'When the previous shot ends in a fade to black, a flash to white, a blank picture or blur, its last frame is taken from before that ending and the continuing shot takes up the state of that frame; the previous shot\'s picture after that frame is not in the continuing shot, so joined directly that stretch plays before the continuing shot.',
]

/** For the agent's orchestration: what continuing costs. */
export const agentContinuityFacts = (locale: MinaLocale): string[] => productionFacts(locale)

/** Said instead when continuity is off, so the agent knows the capability is not there. */
export const continuityOffFact = 'shot continuity: off (no unit continues another; continuation lines in the storyboard are not compiled)'
