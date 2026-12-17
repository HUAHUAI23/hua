export const en = {
  locating: 'Locating…', empty: 'No nodes in this result.', untitled: 'Untitled node',
  textNode: 'Text', image_generation: 'Image generation', video_generation: 'Video generation',
  local_upload: 'Local upload', flow_group: 'Flow group', node_group: 'Node group',
  document_ref: 'Document reference',
  added: 'Nodes added', updated: 'Node updated', read: 'Canvas read', locate: 'Locate',
  unavailable: 'This canvas or node is unavailable.', oneNode: '1 node', count: '{count} nodes', agent: 'Agent',
  title: 'Title', text: 'Text', frame: 'Layout', retry: 'Retry',
  undo: 'Undo', undoing: 'Undoing…', undoFailed: 'Could not verify undo status.',
  checkingUndo: 'Checking…', unknownCall: 'Undo is unavailable for this call.',
  historyCleared: 'Undo history was cleared on restart.',
  superseded: 'A later edit replaced this change.', alreadyUndone: 'Already undone.',
}

export type CanvasCardsLocaleKey = keyof typeof en

export const zh: Record<CanvasCardsLocaleKey, string> = {
  locating: '定位中…', empty: '本次未读取到节点。', untitled: '未命名节点',
  textNode: '文本', image_generation: '图片生成', video_generation: '视频生成',
  local_upload: '本地上传', flow_group: '流程组', node_group: '节点组',
  document_ref: '文档引用',
  added: '已添加节点', updated: '已修改节点', read: '已读取画布', locate: '定位',
  unavailable: '无法定位到该画布或节点。', oneNode: '1 个节点', count: '{count} 个节点', agent: '智能体',
  title: '标题', text: '正文', frame: '布局', retry: '重试',
  undo: '撤销', undoing: '正在撤销…', undoFailed: '无法确认撤销状态。',
  checkingUndo: '正在检查…', unknownCall: '此调用没有可用的撤销记录。',
  historyCleared: '应用重启后，撤销记录已清除。',
  superseded: '后续编辑已覆盖这项更改。', alreadyUndone: '已撤销。',
}
