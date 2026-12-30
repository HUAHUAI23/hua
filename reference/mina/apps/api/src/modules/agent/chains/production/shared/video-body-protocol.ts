/** The compiler consumes the envelope. The body is delivered verbatim. */
export const videoBodyProtocol = (locale: 'en' | 'zh-Hans', header: string): string => locale === 'zh-Hans'
  ? `头部字段逐行书写。<n> 是当前模型支持的秒数，竖线分隔可选值，实际只输出所选值。
${header}
---
分隔线之后是非空的自由正文，直接送给生成模型。正文涉及输入媒体时使用本次可用的 @ref。镜头内容、时间关系和声音以委托范围及当前输入为依据。协议不规定正文段落、构图数量或转场方式。`
  : `Each header field occupies its own line. <n> is a supported duration in seconds. A vertical bar separates allowed values. Emit only the selected value.
${header}
---
A nonempty free-text body follows the separator and goes directly to the generator. Media references in it use the available @refs. Content, timing and sound depend on the commission and current inputs. The protocol imposes no body sections, composition count or transition type.`
