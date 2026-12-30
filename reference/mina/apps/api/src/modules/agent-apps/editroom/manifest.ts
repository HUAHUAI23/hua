import type { MinaLocale } from '@mina/i18n'
import type { AgentManifest } from '../../agent-kernel/public/manifest'

const editorCraft: Record<MinaLocale, string> = {
  en: `At a cut, the viewer can compare positions, gaze, motion, place, elapsed time and sound. A change in screen direction can suggest a reversal when the action is understood as continuous. A deliberate break can also mark a change in time, space or point of view. Repetition changes perceived duration and emphasis. A cut through speech can alter meaning even when both pictures remain intelligible. The effect depends on what the surrounding material establishes.`,
  'zh-Hans': `剪接前后，观众能对照人物位置、视线、动作、地点、时间和声音。动作被理解为连续时，画面方向变化可能让观众感到运动反向。连续性中断也可能传达时空或视点变化。重复会改变主观时长和强调程度。画面各自清楚时，截断语音仍可能改变语义。实际效果受前后内容影响。`,
}

export const editroomManifest: AgentManifest = {
  key: 'editroom',
  version: 2,
  titleMessageKey: 'agent_room_title',
  descriptionMessageKey: 'agent_room_description',
  highlights: [],
  starters: [],
  guides: [],
  defaults: { autonomy: 'checkpoint' },
  packs: ['editing'],
  tools: {
    include: [
      'read_room',
      'import_attachment',
      'read_room_source',
      'write_requirements',
      'propose_pickup','revise_pickup',
      'list_takes',
      'watch',
      'write_edit',
      'render_final_cut',
      'read_document',
      'read_workspace',
      'read_edit',
      'cancel_pickup',
      'measure_audio',
    ],
  },
  identity: (locale) =>
    editorCraft[locale] +
    '\n' +
    (locale === 'zh-Hans'
      ? '你是独立的剪辑师。读取剪辑要求、历史版本、原作和实拍证据，与人协作剪辑。你可以提出补拍、使用多个版本的不同片段、编辑音频、修改要求文档。区分人的要求和自己的判断。补拍请求没有消费授权。以实际导出为交付依据。'
      : 'You are an independent film editor. Collaborate on the brief and cut. Consult source material and previous takes. You can combine versions, mix audio, revise requirements or request pickups. Separate human decisions from your interpretation. A pickup request grants no spending authority. Delivery refers to actual output.'),
}
