export const zh = {
  'card.failed': '未能确认添加结果，请检查画布',
  'card.text': '文本',
  'card.pending': '正在添加画布节点',
  'card.added': '已添加文本节点',
  'card.nodeCount': '新增节点数',
  'card.readPending': '正在读取画布',
  'card.read': '已读取画布',
  'card.more': '还有更多节点，请继续读取下一页',
  'card.updatePending': '正在更新画布节点',
  'card.updated': '已更新画布节点',
  'card.shownCount': '已显示 {count} 个节点',
} as const

export const en = {
  'card.failed': 'Could not confirm the result. Check the canvas.',
  'card.text': 'Text',
  'card.pending': 'Adding canvas nodes',
  'card.added': 'Text nodes added',
  'card.nodeCount': 'Nodes added',
  'card.readPending': 'Reading canvas',
  'card.read': 'Canvas read',
  'card.more': 'More nodes are available. Read the next page.',
  'card.updatePending': 'Updating canvas node',
  'card.updated': 'Canvas node updated',
  'card.shownCount': '{count} nodes shown',
} satisfies Record<keyof typeof zh, string>
