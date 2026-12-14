export const zh = {
  'card.failed': '未能确认添加结果，请检查画布',
  'card.text': '文本',
  'card.pending': '正在添加画布节点',
  'card.added': '已添加文本节点',
  'card.nodeCount': '新增节点数',
} as const

export const en = {
  'card.failed': 'Could not confirm the result. Check the canvas.',
  'card.text': 'Text',
  'card.pending': 'Adding canvas nodes',
  'card.added': 'Text nodes added',
  'card.nodeCount': 'Nodes added',
} satisfies Record<keyof typeof zh, string>
