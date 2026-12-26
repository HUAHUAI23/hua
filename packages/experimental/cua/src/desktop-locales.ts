/** Shared wording for Desktop settings and the conversation's setup controls. */
export const desktopCopy = {
  title: { en: 'Computer use', zh: '电脑操作' },
  enabled: { en: 'Allow the assistant to operate apps', zh: '允许助手操作电脑' },
  purpose: {
    en: 'The assistant can read windows, click and type in approved apps. Stop it at any time in the conversation.',
    zh: '助手可在已授权的应用中读取界面、截屏、点击和输入。可随时在对话中点停止。',
  },
  model: { en: 'Choose a chat model that accepts images before using computer control.', zh: '当前对话模型不支持看图。请切换到支持图片的模型后重试。' },
  permissions: {
    en: 'Hua needs Accessibility to read and operate apps, and Screen Recording to capture the selected window. Open Computer use settings to grant access, then retry.',
    zh: '助手需要辅助功能来读取和操作应用，需要屏幕录制来截取所选窗口。请在「电脑操作」设置里授权，然后重试。',
  },
  choose: { en: 'Open model settings', zh: '打开模型设置' },
  later: { en: 'Later', zh: '稍后' },
  retry: { en: 'Retry', zh: '重试' },
  settings: { en: 'Open settings', zh: '打开设置' },
  failed: { en: 'Could not submit. Try again.', zh: '提交失败，请重试' },
}

/**
 * Explain the destination of observed content before the first application decision.
 * @param provider Display name of the active conversation route.
 * @returns Localized disclosure for the application approval and macOS setup.
 */
export function desktopDisclosure(provider: string) {
  return {
    en: `Hua sends interface text and selected-window screenshots, including any private information, to ${provider}. Custom relays also receive them. Hua Cloud routes them through its gateway to the upstream provider. Screenshots stay with this conversation on this computer.`,
    zh: `界面文字和所选窗口的截屏（可能含隐私）会发给当前对话服务方 ${provider}。如配置了中转，中转方也会收到。使用 Hua 云端时，经 Hua 网关发给上游厂商。截屏随会话保存在本机。`,
  }
}
