/** Slash menu and inline template fields. */
export const en = {
  templates: 'Templates',
  next: 'Next',
  back: 'Back',
  cancel: 'Cancel',
  insert: 'Insert into draft',
  tooLong: 'The result exceeds 64 KiB. Shorten the text.',
  retry: 'Could not insert the text. Try again.',
  bound: 'Session template',
  clear: 'Clear',
  clearError: 'Could not clear the template. Try again.',
}

export type FreeChatLocaleKey = keyof typeof en
export const zh: Record<FreeChatLocaleKey, string> = {
  templates: '模板',
  next: '下一项',
  back: '上一项',
  cancel: '取消',
  insert: '填入输入框',
  tooLong: '内容超过 64 KiB，请缩短文字',
  retry: '未能插入，请重试',
  bound: '会话模板',
  clear: '清除',
  clearError: '未能清除模板，请重试',
}
