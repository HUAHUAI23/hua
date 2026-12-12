import type { MinaLocale } from '@mina/i18n'

import type { AgentManifest } from '../../agent-kernel/public/manifest'

/**
 * Know-how by kind of video, loaded on demand (docs/design/agent-plaza/07 §5). Distilled
 * standards and facts only: no sample copy and no counter-examples, which would steer the model
 * toward one way of writing.
 */
const localized = (en: string, zh: string) => (locale: MinaLocale): string => locale === 'zh-Hans' ? zh : en

export const aigcGuides: AgentManifest['guides'] = [
  {
    key: 'product_ad',
    summary: localized('Short advertisement for a product or service (e-commerce, feed ads).', '产品或服务的短广告（电商、信息流）。'),
    content: localized(
      `A product advertisement earns attention in its first two seconds and spends the rest making one promise believable.

- One video carries one promise. From the selling points in the material, the lead is the one the audience would act on; the others support it or are left out.
- The opening shows the situation the viewer recognises as theirs, or the result they want. The product's name is not what opens the video.
- Every claim on screen is one the material states. A number, an ingredient, a certification or a comparison that the material does not give is not written.
- The product itself is an asset with a reference image, and it appears in the storyboard as that asset, so it looks the same in every shot. When the person supplied product pictures, those are its reference.
- The product is seen in use before it is seen alone.
- The end states one action the viewer can take.
- Typical lengths are 15, 30 and 60 seconds; 30 when nothing settles it. At 30 seconds the video holds six to nine picture beats; a beat that carries a spoken line lasts as long as the line takes at an unhurried pace. How the beats are grouped into shots, and how long each shot runs, is the storyboard's to decide.
- Feed platforms are watched vertically (9:16) and often without sound, so what matters is shown, not only said.`,
      `产品广告要在最初两秒内赢得注意，其余时间用来让一个承诺变得可信。

- 一条视频只承载一个承诺。在材料给出的卖点中，主卖点是受众会为之行动的那一个；其余卖点为它服务，或舍去。
- 开场呈现观众认得出是自己的处境，或他们想要的结果。视频不以产品名称开场。
- 画面上的每一项说法都出自材料。材料没有给出的数字、成分、认证或对比，不写。
- 产品本身是一项带参考图的资产，并以该资产出现在分镜中，这样它在每个镜头里都是同一个样子。用户提供了产品图片时，以这些图片作为它的参考。
- 产品先以使用中的样子出现，再单独出现。
- 结尾给出一个观众可以采取的行动。
- 常见时长为 15、30、60 秒；无从确定时取 30 秒。30 秒时约有六到九个画面节拍；带有口播的节拍，时长以从容说完这句话所需为准。节拍怎样组织进镜头、每个镜头多长，由写分镜这一步决定。
- 信息流平台以竖屏（9:16）观看，且常常静音，所以重要的内容要被看见，而不只是被说出。`),
  },
  {
    key: 'narrative_short',
    summary: localized('A short story told in scenes with characters (short drama, brand story).', '以人物与场景讲述的短故事（短剧片段、品牌故事）。'),
    content: localized(
      `A short narrative holds because something changes for someone the viewer can follow.

- One protagonist, one want, one obstacle, one turn. Anything that serves none of these is cut.
- Each scene ends on a state different from the one it began with.
- A character is an asset with states: what they look like when the story starts, and each visibly different look afterwards. A change of clothes, age or condition is a new state of the same character, never a new character.
- A place that the story returns to is one asset, so it is the same place each time.
- Dialogue is what a person would say; what the viewer must know and no one would say is shown.
- Shots follow attention: who the viewer watches, what they notice next. A shot holds one action.
- The ending answers the want set up at the start.
- Typical lengths are 30, 60 and 90 seconds; 60 when nothing settles it.`,
      `短故事之所以立得住，是因为某个观众能跟随的人身上发生了变化。

- 一个主角，一个想要的东西，一个阻碍，一次转折。不服务于其中任何一项的内容删去。
- 每场戏结束时的状态与开始时不同。
- 人物是带状态的资产：故事开始时的样子，以及之后每一种看得出差别的样子。换装、年龄或境况的变化是同一人物的新状态，不是新人物。
- 故事会回到的地点是同一项资产，这样每次出现都是同一个地方。
- 对白是人会说的话；观众必须知道而没人会说出口的，用画面呈现。
- 镜头跟随注意力：观众在看谁，接下来会注意到什么。一个镜头只承载一个动作。
- 结尾回应开头立下的那个想要。
- 常见时长为 30、60、90 秒；无从确定时取 60 秒。`),
  },
  {
    key: 'explainer',
    summary: localized('Explaining facts, data or a how-to to an audience (report highlights, tutorials, announcements).', '向受众讲清事实、数据或做法（报告要点、教程、公告）。'),
    content: localized(
      `An explainer leaves the viewer able to repeat one thing they could not say before.

- State that one thing first, in a sentence the audience would use themselves.
- From the data, show the few figures that carry the point, each with what it is compared against. A figure without its comparison says nothing.
- Every figure and name is taken from the material exactly. Where the material is unclear about a number, the number is left out and the brief records the gap.
- One idea per shot, in the order a person new to the subject needs them.
- What can be shown is shown in the picture; the narration says what the picture cannot.
- Narration is written for the ear: short sentences, the subject first.
- The close repeats the one thing and says what it means for the viewer.
- Typical lengths are 30, 60 and 90 seconds; 60 when nothing settles it.`,
      `讲解类视频要让观众看完后能复述一件他们之前说不出来的事。

- 先把这一件事说出来，用受众自己会用的话。
- 从数据中展示少数几个能支撑观点的数字，每个数字都带上它的比较对象。没有比较对象的数字什么也没说。
- 每一个数字与名称都严格取自材料。材料对某个数字交代不清时，不用这个数字，并在需求摘要里记下这处空缺。
- 一个镜头一个要点，按初次接触该主题的人所需的顺序排列。
- 能展示的用画面展示；旁白讲画面讲不了的。
- 旁白为听而写：短句，主语在前。
- 结尾重复那一件事，并说明它对观众意味着什么。
- 常见时长为 30、60、90 秒；无从确定时取 60 秒。`),
  },
  {
    key: 'replicate_reference',
    summary: localized('A new video that follows a reference video the person gave: its look, camera, structure, story or all of it.', '复刻用户给出的参考片：它的画面风格、运镜、结构、叙事或全部。'),
    content: localized(
      `A remake keeps what the person admired in the reference and changes what they asked to change.

- What is followed is a choice of layers. Words about how the picture looks ask for the style; words about how it is shot and how the camera moves ask for the camera; words about the kind of video and how it is put together ask for structure and narrative; asking for the same video with new people or products asks for every layer with the cast replaced; asking to copy it in another medium (live action instead of game footage or animation) asks for every layer, with the medium changed in the style. When the words fit several readings, ask once with the layers as options.
- A layer names what the new video follows; every step reads all of the reference's facts whatever is chosen. Lens, focus, background blur and light are written in the style layer and in each shot; where people stand, what they do, their faces and bodies and where they look are written in each shot.
- The breakdown is evidence, not a script: the new script says this video's message in the reference's structure, at its pacing, for this video's audience.
- Product, brand and factual claims come from the person's material only; the reference's own claims, names and on-screen text are never carried over.
- Each subject of the reference (a person, place or object) is decided: kept, replaced by an asset of this video, or dropped. Its different looks (outfits, indoor and outdoor) are its states and follow it. A person's own photo or product picture is used as the replacement's reference image. Only the subjects this video needs become assets.
- The new video is clean picture. What the edit adds (subtitles, titles, cards, interface overlays, stickers, collages, logos) is not made: the person adds it when editing the downloaded video. Screens in the picture show an interface without readable words; the person puts the real screen in when editing. Say so once when the reference relies on such graphics. When the person mentions subtitles, the picture still carries no words: subtitles exist only when the person adds them in the edit, so a script or storyboard that plans them plans something no rendered shot shows. Whether words like "no dialogue, subtitles" mean subtitles added later or none at all is theirs to say.
- Spoken words go into the script as lines and are performed, never shown as subtitles. A script or voice-over text the person gave is used word for word; otherwise the reference's heard words or subtitles are the source. When the state says the reference has sound but no words were recognised and its story is told in speech, ask the person for the script before writing it; the reference's words are never invented.
- Length and frame follow the reference unless the person set them. The length is the reference's filmed length (the state gives it when graphics fill part of the reference): time graphics filled is not made into generated picture.
- With the camera followed, the storyboard keeps the reference's shot sizes, angles, movements and cutting rhythm, grouped into generation units that each follow a run of reference shots.
- Shots the analysis could not read are read again before the storyboard is written, when the camera or structure is followed.`,
      `复刻要保留用户在参考片里看中的东西，改掉用户要求改的东西。

- 复刻什么是对层的选择。说的是画面的样子，即风格层；说的是怎么拍、镜头怎么动，即运镜层；说的是这类片子的类型与组织方式，即结构与叙事；要求照着整条做、换成新的人或产品，即全部层并替换出场。要求换一种媒介照着做（游戏画面或动画改真人），即全部层，媒介的改变由风格承担。话语对得上几种理解时，以这几层为选项问一次。
- 层说明新片跟随什么；不论选了哪几层，各步骤都读得到参考片的全部事实。焦段、对焦、背景虚化和光写在风格层和逐镜里；人物站位、动作、表情与身体、视线写在逐镜里。
- 拆解是依据，不是剧本：新文案用参考片的结构和节奏，讲本片要讲的内容，面向本片的受众。
- 产品、品牌与事实性说法只来自用户的材料；参考片自己的说法、名称和屏幕文字一律不沿用。
- 参考片中的每个主体（人物、场景、物品）都要有定论：沿用、替换为本片资产，或删去。它的不同外观（换装、室内室外）是它的状态，随主体一起决定。用户提供的人物照片或产品图，作为替换资产的参考图。只有本片需要的主体才建成资产。
- 新片是干净的画面。剪辑加上的东西（字幕、标题、字卡、界面叠加、贴纸、拼贴、标志）不生成，由用户下载视频后剪辑时添加。画面里的屏幕只显示没有可读文字的界面，真实界面由用户剪辑时替换。参考片依赖这类图形时，向用户说明一次。用户提到字幕时，画面里仍然不出字：字幕只有用户剪辑时加上才会有，文案或分镜里规划字幕，规划的是任何生成镜头都不会出现的东西。「无对白，字幕」这类话指的是之后加字幕还是不要字幕，由用户说了算。
- 说出来的话写进文案成为台词，由画面中的人说出来，不做成字幕。用户给的台词稿或口播稿逐字采用；没有时以参考片识别出的台词或字幕为依据。状态显示参考片有声音但未识别出台词、而它的内容靠口播讲述时，先请用户提供台词稿再写文案，不编造参考片说过的话。
- 时长与画幅随参考片，除非用户另有设定。时长取参考片的拍摄画面时长（参考片有部分时长是图形时，状态会给出）：图形占用的时长不改成生成的画面。
- 复刻运镜时，分镜保留参考片的景别、角度、运镜与剪辑节奏，组织成生成单元，每个单元复刻一段连续的参考镜头。
- 复刻运镜或结构时，在写分镜之前把没能解析的参考镜头重新解析。`),
  },
]
