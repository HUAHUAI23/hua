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
    summary: localized('Product claims, identification and viewing conditions.', '产品说法、识别与观看条件。'),
    content: localized(
      `A product claim is supported only within the conditions documented by its source. If those conditions disappear, the apparent claim may be broader than the evidence.
The visible relationship between a product, its use and an outcome affects which cause viewers attribute to that outcome. A sequence can imply causation even without words.
Changes in shape, markings or packaging can make two appearances look like different products. A shared reference links their identity but does not guarantee visual agreement.
When sound is unavailable, audio-only information is absent. Cropping and overlays change the visible area. Readability varies with size, contrast, motion and exposure time.`,
      `产品说法的证据范围取决于材料记载的条件。条件消失时，观众理解的适用范围可能超出证据。
产品、使用过程和结果之间可见的关系会影响归因。即使没有文字，画面顺序也可能暗示因果。
形状、标识或包装变化可能使同一产品被认作不同产品。共用参考图建立身份关联，无法保证每次呈现完全一致。
无声观看时，声音独有的信息不可获得。裁切和遮挡会改变可见范围。文字可读性受尺寸、对比、运动和停留时间影响。`),
  },
  {
    key: 'narrative_short',
    summary: localized('Story information, character identity and audience understanding.', '叙事信息、人物身份与观众理解。'),
    content: localized(
      `A viewer's account of events depends on what was perceptible at that point. Later information can change the interpretation of an earlier event. Uncertainty can be intentional.
When people act with different knowledge, the apparent reason for an action depends on whose knowledge is available to the viewer.
Changes in appearance, location, voice or behavior can indicate a changed state or a different identity. Recurring cues affect that reading.
When several events compete for attention, some may be missed. Their timing and relationships can also convey information that separate views would not. The effect depends on performance, framing, sound and context.`,
      `观众在某一时刻对事件的理解取决于当时能够感知的信息。后续信息可能改变对早先事件的解释。不确定性也可能是作品有意保留的效果。
人物掌握的信息不同时，观众能接触到谁的信息会影响对行为动机的理解。
外貌、位置、声音或行为变化可能被理解为状态变化，也可能被理解为身份变化。反复出现的识别线索会影响这种判断。
同时发生的事件争夺注意力时，部分信息可能被忽略。事件的时序和关系也可能传达分开呈现时缺失的信息。实际效果取决于表演、构图、声音和上下文。`),
  },
  {
    key: 'explainer',
    summary: localized('Evidence, comprehension and comparisons.', '证据、理解与比较。'),
    content: localized(
      `A comparison changes meaning when units, populations, dates, baselines or uncertainty differ. The same values can convey different apparent differences at different scales.
The material may establish a correlation without establishing its cause. A visualization can imply a relationship absent from the source.
When later information depends on a term, the audience's familiarity with it affects comprehension. Concurrent narration and graphics can reinforce each other or compete for attention. Their timing changes which claims viewers connect to which evidence.`,
      `数据的单位、样本、时间、基准或不确定性不同时，比较的含义会改变。相同数值在不同尺度下呈现出的差距可能不同。
材料能够支撑相关性时，因果关系仍可能未知。可视化也可能暗示材料中没有的关系。
后续信息依赖某个概念时，受众对该概念的熟悉程度会影响理解。同时出现的旁白与图文可以相互印证，也可能争夺注意力。出现时机会影响观众把哪些说法与哪些证据联系起来。`),
  },
  {
    key: 'replicate_reference',
    summary: localized('Reference evidence, scope of similarity and differences.', '参考证据、相似范围与差异。'),
    content: localized(
      `What is observed in a reference, what the person wants to carry over, and what the new work shows are separate facts. Resemblance in one dimension does not establish resemblance in another.
Sampling may miss brief actions and transitions. A transcript records words but does not establish who is visible. Unread footage and unheard audio leave gaps in the evidence.
A change in cast, product, setting or duration can change what an otherwise similar event communicates. The person's choices about preservation, replacement and omission apply to the elements they addressed. Permission to analyze a reference does not authorize sending its clips to a generator.`,
      `参考片中观察到的内容、用户要求沿用的范围和新作品实际呈现的内容是三类事实。在一个维度上相似，无法据此推断其他维度也相似。
抽帧可能遗漏短暂动作与转场。转写能记录话语，无法单独证明画面中出现了谁。未读画面和未听到的声音留下证据空白。
人物、产品、场景或时长发生变化时，相似的事件可能传达不同含义。用户明确要求保留、替换或省略的决定适用于其指定对象。允许分析参考片不等于授权把片段发给生成服务。`),
  },
]
