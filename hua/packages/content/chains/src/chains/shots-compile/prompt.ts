/** `shots_compile` 的中英文系统与输出协议。 */
import type { PromptLocale, PromptProtocols } from '@hua/prompt-packs'

const output = (locale: PromptLocale): string => locale === 'zh-Hans'
  ? `只返回当前镜头的镜头制作协议，不要返回 JSON、XML、代码围栏或解释。当前请求的 shotIds 只有一个，必须只处理这个镜头。保留分镜正文中的人物、场景、动作、对白、@ref 和明确的手工修改。素材用 @ 加清单中的名称，如 @旧港口。重名时加（角色）、（场景）或（道具）。状态和图片沿用原键。不要引入相邻镜头的内容。保留源分镜时长，未指定时采用模型默认时长。不要写画幅。edits 中的正文和首帧必须保留，firstFrame 为 null 表示移除。\n\n格式：\nduration: <正整数>s\n---\n<视频生成描述，可包含稳定 @ref>\n--- keyframe ---\n<可选的第 0 秒首帧描述，可包含稳定 @ref>\n\n只有确实需要固定首帧时才输出 keyframe 段。若输入已有首帧描述，除非当前请求明确要求重写，否则原样保留。`
  : `Return only the current shot production protocol. Do not return JSON, XML, code fences, or commentary. The shotIds array contains one target, and you must process only that shot. Preserve subjects, setting, actions, dialogue, @refs, and explicit hand edits from the storyboard. Use @name for assets, adding （角色）, （场景） or （道具） for shared names. Keep state and image keys. Do not import content from neighboring shots. Keep the source duration or use the model default when unspecified. Omit aspect ratio. Keep fields in edits verbatim. A null firstFrame removes the opening frame.\n\nFormat:\nduration: <positive integer>s\n---\n<video generation description, with stable @refs when needed>\n--- keyframe ---\n<optional frame-0 description, with stable @refs when needed>\n\nInclude the keyframe section only when a fixed opening frame is needed. If the source already has a keyframe description, preserve it verbatim unless this request explicitly asks to rewrite it.`

/** Host 在提示词包外层装配的固定协议。 */
export const shotsCompileProtocols: Readonly<Record<PromptLocale, PromptProtocols>> = {
  en: {
    system: `You are Hua's video prompt engineer. Write concrete production descriptions in English. The deterministic compiler will resolve references and model capabilities after you return.`,
    output: output('en'),
  },
  'zh-Hans': {
    system: `你是 Hua 的视频提示词工程师。请使用简体中文写具体的制作描述。模型返回后由确定性编译器解析引用并检查模型能力。`,
    output: output('zh-Hans'),
  },
}
