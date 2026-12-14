/** Account section dictionaries. */
export const en = {
  nav: 'Account', title: 'Hua account', signedOut: 'You are not signed in.', signIn: 'Sign in',
  signingIn: 'Preparing sign-in…', code: 'Enter this code in your browser', verify: 'Open verification page',
  cancel: 'Cancel sign-in', signedIn: 'Signed in', tier: 'Membership', signOut: 'Sign out', retry: 'Retry',
  offline: 'The account service is unavailable. Your local work remains available.',
  networkError: 'Could not reach the account service.', protocolError: 'The account service returned an invalid response.',
  keychainError: 'Secure storage is unavailable. Your sign-in could not be saved.',
  expired: 'This sign-in request expired. Start again.', loading: 'Loading account…',
} as const
export const zh = {
  nav: '账号', title: 'Hua 账号', signedOut: '尚未登录', signIn: '登录', signingIn: '正在准备登录…',
  code: '请在浏览器中输入此代码', verify: '打开验证页面', cancel: '取消登录', signedIn: '已登录',
  tier: '会员档位', signOut: '退出登录', retry: '重试', offline: '账号服务暂时不可用，本地创作不受影响',
  networkError: '无法连接账号服务', protocolError: '账号服务返回了无效响应',
  keychainError: '系统安全存储不可用，无法保存登录状态', expired: '登录请求已过期，请重新开始', loading: '正在加载账号…',
} as const
export type AccountLocaleKey = keyof typeof en
