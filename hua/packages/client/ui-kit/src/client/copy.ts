/** Copy shared by every kit dialog. Consumers spread these entries into their own locale dictionaries. */

/** English entries (sentence case). */
export const kitEn = {
  kitPlay: 'Play', kitPause: 'Pause', kitSeek: 'Seek', kitAudioFailed: 'Unable to play audio',
  kitRecent: 'Recently updated', kitLocale: 'en', kitToday: 'Today', kitYesterday: 'Yesterday',
  kitNoModules: 'No modules yet',
  kitModuleName: 'Module name',
  kitModuleOff: 'Off',
  kitModuleEnabled: 'Enable module',
  kitMoveUp: 'Move up',
  kitMoveDown: 'Move down',
  kitDeleteModule: 'Delete module',
  kitModuleContent: 'Module content',
  kitAddModule: 'Add module',
  kitModules: 'Modules',
  kitFullPreview: 'Full preview',
  kitClose: 'Close',
  kitCancel: 'Cancel',
  kitDiscardQuestion: 'Discard unsaved changes?',
  kitDiscardConfirm: 'Discard',
  kitDiscardKeep: 'Keep editing',
  kitAdvanced: 'Advanced settings',
  kitCustomized: 'Changed',
  kitShowSecret: 'Show key',
  kitHideSecret: 'Hide key',
  kitStepDone: 'Done',
} as const

/** Keys a consumer dictionary gains by spreading the kit entries. */
export type KitLocaleKey = keyof typeof kitEn

/** Simplified Chinese entries. */
export const kitZh: Record<KitLocaleKey, string> = {
  kitPlay: '播放', kitPause: '暂停', kitSeek: '播放进度', kitAudioFailed: '无法播放音频',
  kitRecent: '最近更新', kitLocale: 'zh-CN', kitToday: '今天', kitYesterday: '昨天',
  kitNoModules: '还没有模块',
  kitModuleName: '模块名称',
  kitModuleOff: '已停用',
  kitModuleEnabled: '启用模块',
  kitMoveUp: '上移',
  kitMoveDown: '下移',
  kitDeleteModule: '删除模块',
  kitModuleContent: '模块正文',
  kitAddModule: '添加模块',
  kitModules: '模块',
  kitFullPreview: '完整预览',
  kitClose: '关闭',
  kitCancel: '取消',
  kitDiscardQuestion: '放弃未保存的内容？',
  kitDiscardConfirm: '放弃',
  kitDiscardKeep: '继续编辑',
  kitAdvanced: '高级设置',
  kitCustomized: '已修改',
  kitShowSecret: '显示密钥',
  kitHideSecret: '隐藏密钥',
  kitStepDone: '已完成',
}

/** Translator of any consumer namespace that spreads the kit entries. */
export type KitTranslate = (key: KitLocaleKey) => string

/** Guidance shared by the task queue, generation cards and canvas. */
export const generationEn = {
  reviewProgress: 'Registering media', reviewImage: 'Image', reviewDenied: 'Registration rejected. Replace the image.',
  reviewUnspecified: 'The provider gave no reason.',
  reviewSource: 'The provider could not fetch the media. Check the relay and retry.',
  reviewAccess: 'Check the provider permissions and media registration settings.',
  reviewUpload: 'Registration upload timed out. Try a smaller file.',
  reviewFailure: 'Media registration failed. Check the connection and retry.',
  requestPlanned: 'Run inputs before submission', requestPending: 'Input not ready', requestNoModel: 'No model selected',
  requestService: 'Service', requestCloud: 'Cloud AI',
  requestTitle: 'Submitted prompt and settings', requestCopy: 'Copy details', requestCopied: 'Copied',
  requestCopyFailed: 'Could not copy. Select the text to copy it manually.', requestEmpty: 'No prompt',
  requestSeconds: 's', requestAuto: 'Auto duration', requestMedia: 'Reference media',
  requestImage: 'Image', requestVideo: 'Video', requestAudio: 'Audio', requestFirst: 'First frame', requestLast: 'Last frame',
  modelPaused: 'Model unavailable. This task has not been sent. Turn the plugin back on to resume, or cancel the task.',
  modelPendingReceipt: 'Model unavailable. The provider may have accepted and charged for this task. Turn the plugin back on to check the original request. Do not resubmit.',
  modelAccepted: 'Model unavailable. The provider accepted the task. Turn the plugin back on to resume tracking. Stopping tracking will not cancel the remote task or prevent charges.',
  modelCloudAccepted: 'The cloud service accepted this task. Turn the model plugin back on to check its status. Do not resubmit.',
  modelCloudDownload: 'The cloud result is ready. Turn the model plugin back on to resume the download.',
  stopTracking: 'Stop tracking',
  trackingStopped: 'Tracking stopped',
  pollingStopped: 'Local tracking stopped. The provider may still run the task and charge you. Check with the provider before resubmitting.',
}

/** Chinese guidance for the same task states. */
export const generationZh: Record<keyof typeof generationEn, string> = {
  reviewProgress: '素材备案中', reviewImage: '图片', reviewDenied: '备案被拒，请更换图片',
  reviewUnspecified: '厂商未说明原因',
  reviewSource: '厂商无法读取素材，请检查中转设置后重试',
  reviewAccess: '请检查厂商权限和视频连接的素材备案设置',
  reviewUpload: '备案上传超时，请减小文件后重试',
  reviewFailure: '素材备案失败，请检查网络后重试',
  requestPlanned: '本次运行的待提交参数', requestPending: '素材未就绪', requestNoModel: '未选模型',
  requestService: '服务', requestCloud: '云端 AI',
  requestTitle: '本次提交的提示词和参数', requestCopy: '复制详情', requestCopied: '已复制',
  requestCopyFailed: '复制失败，请选中文字手动复制', requestEmpty: '未填写提示词',
  requestSeconds: '秒', requestAuto: '自动时长', requestMedia: '参考素材',
  requestImage: '图片', requestVideo: '视频', requestAudio: '音频', requestFirst: '首帧', requestLast: '尾帧',
  modelPaused: '模型不可用，任务已暂停。尚未发送，重新启用插件后继续，也可取消任务。',
  modelPendingReceipt: '模型不可用，任务已暂停。尚未收到回执，厂商可能已受理并计费。请重新启用插件核对原请求，勿重复提交。',
  modelAccepted: '模型不可用，任务已暂停。厂商已受理，重新启用插件后继续查询。停止跟踪只在本机生效，厂商仍可能计费。',
  modelCloudAccepted: '云端已受理任务。重新启用模型插件后继续查询，勿重复提交',
  modelCloudDownload: '云端已生成结果。重新启用模型插件后继续下载',
  stopTracking: '停止跟踪',
  trackingStopped: '已停止跟踪',
  pollingStopped: '已停止本地跟踪，厂商可能仍在执行并计费。请先向厂商核实，勿重复提交。',
}

/**
 * Select guidance and the available action from the persisted submission stage.
 * @param task - Current generation task or canvas run.
 * @returns Locale key while the provider plugin is unavailable.
 */
export function generationPause(task?: { status?: string; modelDisplay?: { unavailable: boolean }; cloudDisplay?: { phase: string } | undefined }) {
  if (!task?.modelDisplay?.unavailable) return
  if (task.status === 'queued') return 'modelPaused'
  if (task.status === 'submitting') return 'modelPendingReceipt'
  if (task.status === 'running') return task.cloudDisplay ? 'modelCloudAccepted' : 'modelAccepted'
  if (task.status === 'downloading' && task.cloudDisplay) return 'modelCloudDownload'
}

function reviewMessage(reason: string | undefined) {
  switch (reason) {
    case 'unspecified': return 'reviewUnspecified'
    case 'rejected': return 'reviewDenied'
    case 'upload_timeout': return 'reviewUpload'
    case 'source_unreachable': return 'reviewSource'
    case 'bucket_missing':
    case 'auth_failed':
    case 'permission_denied':
    case 'space_unavailable': return 'reviewAccess'
    case 'transient': return 'reviewFailure'
    default: return undefined
  }
}

/** @param code 备案失败类别或生成任务错误码。@param detail 任务中的备案原因和可选图片序号。@param t 当前语言。@returns 可展示的失败原因。 */
export function reviewFailureText(code: string | undefined, detail: string | undefined, t: (key: keyof typeof generationEn) => string) {
  if (code !== 'HUA_TASK_MEDIA_REVIEW_FAILED' && code !== 'HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT') {
    const message = reviewMessage(code)
    return message && t(message)
  }
  const match = /^HUA_MEDIA_REVIEW_([A-Z_]+)(?::([1-9][0-9]*))?$/.exec(detail ?? '')
  if (code === 'HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT' && !match) return
  const prefix = match?.[2] ? t('reviewImage') + ' ' + match[2] + ' · ' : ''
  return prefix + t(reviewMessage(match?.[1]?.toLowerCase()) ?? 'reviewFailure')
}
