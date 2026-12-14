export const en = {
  fullscreen: 'Full screen', restore: 'Restore layout',
  panel: 'Canvas',
  home: 'Your canvases',
  newCanvas: 'New canvas',
  title: 'Canvas title',
  open: 'Open canvas',
  empty: 'Create a canvas to begin.',
  message: 'Describe what you want to create',
  send: 'Send',
  retry: 'Retry',
  conversation: 'Conversation',
  collapse: 'Hide conversation',
  expand: 'Show conversation',
  loading: 'Loading canvases…',
  error: 'Could not load canvases.',
} as const

export const zh = {
  fullscreen: '全屏对话', restore: '退出全屏',
  panel: '画布',
  home: '你的画布',
  newCanvas: '新建画布',
  title: '画布标题',
  open: '打开画布',
  empty: '新建画布以开始创作。',
  message: '描述你想创作的内容',
  send: '发送',
  retry: '重试',
  conversation: '对话',
  collapse: '收起对话',
  expand: '展开对话',
  loading: '正在加载画布…',
  error: '无法加载画布。',
} as const

export type CanvasLocaleKey = keyof typeof zh
