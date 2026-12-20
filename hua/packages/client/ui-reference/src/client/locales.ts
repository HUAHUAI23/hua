/** 参考片回放和交互文案。 */
export const zh = {
  reference_attach: '已绑定参考片', reference_sample: '本地采样', reference_analyze: '参考片分析',
  reference_read: '参考片', reference_save: '已保存分镜', reference_cancel: '分析用量', reference_detach: '已解除绑定',
  queued: '已排队', running: '分析中', failed: '分析失败', interrupted: '已中断', succeeded: '已完成',
  cancelling: '正在取消', cancelled: '已取消', batches: '{done}/{total} 批', badBatch: '第 {batch} 批返回无效，请检查选段后重新审批。',
  limit: '费用上限', spent: '已知费用', unknown: '部分费用尚未确认，请核对账单。',
  cancel: '取消分析', confirm: '确认取消', keep: '继续分析', finished: '任务已结束', sent: '已请求取消', cancelFailed: '未能确认取消，请查看后台任务。',
  preview: '打开参考片', unavailable: '无法播放原片，请检查本地视频。', version: '第 {n} 版', empty: '暂无镜头',
  noSources: '暂无参考片', retained: '已保留分镜文档', changes: '查看差异', truncated: '摘要已截断', frames: '{n} 帧',
  added: '新增', removed: '移除', startMs: '起点', endMs: '终点', frameMs: '来源帧', framing: '景别',
  camera: '运镜', action: '动作', transition: '转场', refs: '资产引用', imagePrompt: '首帧提示词', videoPrompt: '视频提示词', limitations: '局限',
}

export const en: Record<keyof typeof zh, string> = {
  reference_attach: 'Reference attached', reference_sample: 'Local samples', reference_analyze: 'Reference analysis',
  reference_read: 'Reference video', reference_save: 'Storyboard saved', reference_cancel: 'Analysis usage', reference_detach: 'Reference detached',
  queued: 'Queued', running: 'Analyzing', failed: 'Analysis failed', interrupted: 'Interrupted', succeeded: 'Completed',
  cancelling: 'Cancelling', cancelled: 'Cancelled', batches: '{done}/{total} batches', badBatch: 'Invalid response in batch {batch}. Check the range before approving again.',
  limit: 'Cost limit', spent: 'Known cost', unknown: 'Some charges are unconfirmed. Check your bill.',
  cancel: 'Cancel analysis', confirm: 'Confirm cancellation', keep: 'Keep analyzing', finished: 'Job already finished', sent: 'Cancellation requested', cancelFailed: 'Cancellation unconfirmed. Check background jobs.',
  preview: 'Open reference video', unavailable: 'Unable to play the source. Check the local video.', version: 'Version {n}', empty: 'No shots yet',
  noSources: 'No references yet', retained: 'Storyboard retained', changes: 'View changes', truncated: 'Summary truncated', frames: '{n} frames',
  added: 'Added', removed: 'Removed', startMs: 'Start', endMs: 'End', frameMs: 'Samples', framing: 'Framing',
  camera: 'Camera', action: 'Action', transition: 'Transition', refs: 'Assets', imagePrompt: 'First frame prompt', videoPrompt: 'Video prompt', limitations: 'Limitations',
}
