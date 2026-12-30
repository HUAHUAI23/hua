/** 分镜编译报告在对话和参考片面板使用相同的名称、时长和提示。 */
import type { CompileReport, PlanItem } from '@hua/contracts'

/** 中文镜头标签与编译提示。 */
export const shotZh = {
  shotNumber: '镜头 {n}', shotReady: '可插入', shotAdjust: '时长需要调整',
  shotCheck: '请检查镜头设置和引用', shotStale: '分镜、资产或画布已变化，请重新编译',
  shotMissing: '请补充引用素材', shotImage: '请为引用的资产添加图片', shotDenied: '请允许使用引用素材',
  shotLimit: '引用素材超过模型上限，请减少引用', shotUnsupported: '模型不支持此类引用，请更换模型或移除引用',
  shotAudio: '引用音频时还需添加图片或视频', shotFrame: '请选择首帧图片模型',
  shotInput: '请补充当前生成方式需要的画面', shotAuto: '此模型只支持自动时长',
  shotMode: '模型不支持所选生成方式', shotOrder: '请检查镜头顺序和接续关系',
  shotHeader: '请检查镜头标题、编号和正文', shotDuration: '请填写有效的镜头时长',
  shotDuplicate: '镜头编号重复，请修改分镜', shotMerged: '已合并重复引用', shotSubstitution: '已使用其他可用造型',
  shotTextVideo: '文字生成视频', shotFirstVideo: '首帧生成视频', shotBothVideo: '首尾帧生成视频', shotRefVideo: '参考图生成视频',
  shotPreserved: '已保留手动修改', shotInserted: '已插入画布', shotReview: '请展开报告查看需调整的镜头',
  durationSeparator: '、', shotTiming: '要求 {requested} 秒 · 可选 {options} 秒', nearestTiming: '最近可用 {seconds} 秒',
}

/** English shot labels and compilation messages. */
export const shotEn: Record<keyof typeof shotZh, string> = {
  shotNumber: 'Shot {n}', shotReady: 'Ready', shotAdjust: 'Duration needs adjustment',
  shotCheck: 'Check shot settings and references', shotStale: 'The storyboard, assets or canvas changed. Compile again.',
  shotMissing: 'Add the missing reference', shotImage: 'Add an image to the referenced asset', shotDenied: 'Allow access to the reference',
  shotLimit: 'Reduce the number of references to fit the model limit', shotUnsupported: 'Choose a model that supports this reference or remove it',
  shotAudio: 'Add an image or video alongside the audio reference', shotFrame: 'Choose an image model for the first frame',
  shotInput: 'Add the visual input required for this mode', shotAuto: 'This model only supports automatic duration',
  shotMode: 'This model does not support the selected mode', shotOrder: 'Check shot order and continuity',
  shotHeader: 'Check the shot title, number and description', shotDuration: 'Enter a valid shot duration',
  shotDuplicate: 'Use unique shot numbers and identifiers', shotMerged: 'Duplicate references merged', shotSubstitution: 'Used another available look',
  shotTextVideo: 'Text to video', shotFirstVideo: 'First frame to video', shotBothVideo: 'First and last frames to video', shotRefVideo: 'Reference images to video',
  shotPreserved: 'Manual edits kept', shotInserted: 'Inserted into canvas', shotReview: 'Open the report to see which shots need changes',
  durationSeparator: ', ', shotTiming: 'Requested {requested} s · Available {options} s', nearestTiming: 'Nearest {seconds} s',
}

type Key = keyof typeof shotZh
type Translate = (key: Key) => string
const modes = {
  text_to_video: 'shotTextVideo', first_frame: 'shotFirstVideo',
  first_last_frame: 'shotBothVideo', reference_images: 'shotRefVideo',
} as const satisfies Record<NonNullable<CompileReport['mode']>, Key>

const guidance = new Map<string, Key>(Object.entries({
  missing_first_frame_model: 'shotFrame', missing_mode_input: 'shotInput', automatic_duration_required: 'shotAuto',
  no_supported_video_mode: 'shotMode', missing_predecessor: 'shotOrder', missing_predecessor_shot: 'shotOrder',
  invalid_duration: 'shotDuration', invalid_predecessor: 'shotOrder', forward_predecessor: 'shotOrder', predecessor_cycle: 'shotOrder',
  invalid_shot_header: 'shotHeader', invalid_shot_number: 'shotHeader', INVALID_SHOT_PRODUCTION: 'shotHeader', missing_shot_id: 'shotHeader',
  continuation_cycle: 'shotOrder', INVALID_SHOT_SOURCE: 'shotOrder', duplicate_shot_id: 'shotDuplicate', duplicate_shot_number: 'shotDuplicate',
  reference_without_image: 'shotImage', unknown_reference: 'shotMissing', MISSING_SHOT_REFERENCES: 'shotMissing',
  unauthorized_voice: 'shotDenied', unauthorized_upload: 'shotDenied',
  reference_audio_requires_visual_input: 'shotAudio', state_substituted: 'shotSubstitution',
  reference_image_cap_exceeded: 'shotLimit', reference_audio_cap_exceeded: 'shotLimit', reference_video_cap_exceeded: 'shotLimit',
  reference_image_unsupported: 'shotUnsupported', reference_audio_unsupported: 'shotUnsupported', reference_video_unsupported: 'shotUnsupported',
  HUA_CHAIN_STALE_INPUT: 'shotStale', HUA_CANVAS_FINGERPRINT_CONFLICT: 'shotStale',
} as const))

/**
 * @param code - 诊断码。
 * @returns 对应的用户提示键，未知诊断不显示内部值。
 */
export function shotGuidance(code: string): Key {
  return guidance.get(code) ?? 'shotCheck'
}

/**
 * @param t - 当前语言。
 * @param number - 展示顺序。
 * @param item - 已编译镜头。
 * @returns 序号和可用标题。
 */
export function shotLabel(t: Translate, number: number, item?: PlanItem): string {
  const label = t('shotNumber').replace('{n}', String(number))
  const title = item?.nodes.find(node => node.nodeType === 'video_generation')?.title.trim()
  return title && title !== item?.identity.shotId ? label + ' · ' + title : label
}

/**
 * @param t - 当前语言。
 * @param report - 当前镜头的编译报告。
 * @returns 展示用生成方式、状态和诊断。
 */
export function shotReport(t: Translate, report: CompileReport) {
  const options = [...new Set(report.availableDurationSeconds)].sort((a, b) => a - b)
  const [first] = options
  const continuous = first !== undefined && options.length > 1 && options.every((n, i) => n === first + i)
  const reasons = new Set(report.blockedRefs.map(ref => ref.reason))
  const notes = new Set(report.issues.filter(issue => !reasons.has(issue.code)).map(issue => t(shotGuidance(issue.code))))
  const adjusted = report.adjustments.some(item => item.code === 'duration_clamped')
  const other = reasons.size > 0 || report.issues.some(issue => issue.severity === 'error')
  const mode = report.mode && t(modes[report.mode])
  for (const { code, before, after } of report.adjustments) {
    if (code === 'duplicate_reference_merged') notes.add(t('shotMerged'))
    if (code === 'mode_fallback' && typeof before === 'string' && Object.hasOwn(modes, before) && mode) {
      notes.add(t(modes[before as keyof typeof modes]) + ' → ' + mode)
    }
    if (code === 'duration_clamped' && !options.length && typeof before === 'number' && typeof after === 'number') {
      notes.add(String(before) + ' → ' + String(after) + ' s')
    }
  }
  return {
    options: continuous ? [first, options.at(-1)].join('–') : options.join(t('durationSeparator')),
    mode, status: other ? undefined : t(adjusted ? 'shotAdjust' : 'shotReady'), notes: [...notes],
  }
}
