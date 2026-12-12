type MinaLocale = 'en' | 'zh-Hans'

/**
 * What editing can do with footage that exists (docs/design/agent-plaza/40 §3.2). Facts of the
 * mechanism: what each kind of change produces. They never say what to choose; the editor decides,
 * and the review reads the same facts when it judges whether an issue is one editing can resolve.
 */
export const editingFacts = (locale: MinaLocale): string[] => locale === 'zh-Hans' ? [
  '剪辑表里每一段是某个版本的一段原素材（in–out，毫秒）；同一个版本可以切成多段；每个版本都能用，包括较早的提示词生成的版本。',
  '从一个连续构图中间去掉一段，两侧机位和景别相同，接缝是一次跳剪：人物的位置和姿态在接缝处突然变化。接缝落在实测硬切上时，就是素材里原本的剪辑点。',
  '同一镜头的两个版本都拍到同一个动作阶段时，可以在这个阶段里从一个版本切到另一个版本，动作被剪辑点带过去；只有一个版本拍到时，换版本的位置只能在这段动作之外。',
  '片段的声音跟着画面一起切：去掉一段画面，这段里的台词和环境声也一起去掉；硬切处的声音有约 30 毫秒的交叉淡化。',
  'reframe（裁切放大）：画面以 (x, y) 为中心裁切、放大 zoom 倍后充满画面；放大越多，清晰度越低；裁到画外的部分（包括那里的畸变）不再出现。同一机位去掉一段后，把一侧放大，接缝两侧的景别就不同，观众把它读作一次剪辑而不是跳剪。',
  'speed（变速）：按倍速播放，声音保持音高；慢放让动作变长、变慢，快放让动作变短、变快；口型和台词一起变速。',
  'holdMs（定格）：最后一帧在画面上停留这么久；定格期间声音按原素材继续往后播放，原素材后面没有声音时是静音。',
  'audioShiftMs（声音先入或延续）：这一段开头的声音剪辑点相对画面剪辑点的偏移。为负时，这一段的声音提前在上一段的画面下进入；为正时，上一段的声音延续到这一段的画面下。台词或声音跨过画面剪辑点时，剪辑点被声音带过去。偏移超出原素材的部分是静音。',
  'dissolveMs（叠化）：这一段在上一段的结尾上叠化进入，这段时间里两段的画面和声音交叠，成片相应变短；叠化最长等于两段中较短的一段；观众把叠化读作时间或段落的过渡。',
  '画面里的畸变在剪辑里修不了：能做的是剪掉它、把它裁到画外，或者换一个版本。没有任何版本拍到的内容，剪辑补不出来。',
] : [
  'Each clip of the edit is a range (in–out, milliseconds) of one take\'s footage; one take can be cut into several clips; every take can be used, those rendered from an earlier prompt included.',
  'Taking a stretch out of the middle of one continuous composition leaves the same camera and framing on both sides: the seam is a jump cut, where people\'s position and posture change at once. A seam on a measured hard cut is a cut the footage already had.',
  'When two takes of a shot both hold the same phase of an action, the edit can pass from one take to the other inside that phase and the cut is carried by the action; when only one take holds it, a change of take can only fall outside that action.',
  'A clip\'s sound is cut with its picture: taking out a stretch of picture takes out its lines and ambience too; at a hard cut the sound crossfades over about 30 ms.',
  'reframe: the picture is cropped around (x, y) and enlarged zoom times to fill the frame; the more it is enlarged the less sharp it is; what is cropped away (a defect there included) is no longer seen. After a stretch is taken out of one camera\'s footage, enlarging one side gives the two sides different framings, and the audience reads a cut rather than a jump.',
  'speed: the clip plays at that rate with its sound at the same pitch; slow motion makes an action longer and slower, fast motion shorter and quicker; lips and lines change speed with it.',
  'holdMs: the last frame stays on screen that long; meanwhile the sound plays on from the footage after the range, and is silent where the footage has no more sound.',
  'audioShiftMs: how far this clip\'s sound cut sits from its picture cut. Negative, this clip\'s sound starts under the previous picture; positive, the previous clip\'s sound runs on under this picture. A line or a sound across the picture cut carries the cut. Any part of the shift beyond the footage is silent.',
  'dissolveMs: this clip dissolves in over the end of the previous one; picture and sound of both overlap for that time and the edit is that much shorter; a dissolve is at most as long as the shorter of the two clips; the audience reads a dissolve as a passage of time or a change of section.',
  'A defect inside the picture cannot be repaired in editing: it can be cut out, cropped out of frame, or replaced by another take. What no take shows, editing cannot supply.',
]

export const editingFactsText = (locale: MinaLocale): string =>
  [locale === 'zh-Hans' ? '## 剪辑能做什么' : '## What editing can do', ...editingFacts(locale).map(line => `- ${line}`)].join('\n')
