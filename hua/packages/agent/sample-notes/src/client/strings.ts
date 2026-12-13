export const zh = {
  'panel.title': '会话便笺',
  'panel.empty': '还没有便笺',
  'panel.error': '便笺未能加载',
  'panel.retry': '重试',
  'card.added': '已记下便笺',
  'card.listed': '会话便笺',
  'card.removed': '已移除便笺',
  'card.pending': '便笺操作进行中',
} as const

export const en = {
  'panel.title': 'Session notes',
  'panel.empty': 'No notes yet',
  'panel.error': 'Notes could not be loaded',
  'panel.retry': 'Retry',
  'card.added': 'Note saved',
  'card.listed': 'Session notes',
  'card.removed': 'Note removed',
  'card.pending': 'Note action in progress',
} satisfies Record<keyof typeof zh, string>
