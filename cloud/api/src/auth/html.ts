const copy = {
  en: {
    title: 'Authorize Hua desktop',
    lead: 'Sign in to your Hua account to authorize this desktop.',
    code: 'Device code',
    username: 'Email address',
    password: 'Password',
    signIn: 'Continue',
    confirm: 'Authorize this device?',
    approve: 'Authorize device',
    return: 'After authorization, return to the Hua desktop app.',
    invalid: 'This device code is invalid or has expired. Return to Hua and start again.',
    failed: 'The email address or password is incorrect.',
    retry: 'Try again',
  },
  zh: {
    title: '授权 Hua 桌面端',
    lead: '登录 Hua 账号以授权这台桌面设备。',
    code: '设备代码',
    username: '邮箱',
    password: '密码',
    signIn: '继续',
    confirm: '授权这台设备？',
    approve: '授权设备',
    return: '授权后请返回 Hua 桌面应用。',
    invalid: '设备代码无效或已过期。请返回 Hua 重新开始。',
    failed: '邮箱或密码不正确。',
    retry: '重试',
  },
} as const

function isChinese(acceptLanguage: string | undefined): boolean {
  return acceptLanguage?.toLowerCase().startsWith('zh') ?? false
}

/** Renders a minimal localized login page for device authorization. */
export function loginPage(userCode: string, acceptLanguage: string | undefined, failed = false): string {
  const locale = isChinese(acceptLanguage) ? copy.zh : copy.en
  const message = failed ? `<p class="error">${locale.failed}</p>` : ''
  return document(locale.title, `<h1>${locale.title}</h1><p>${locale.lead}</p>${message}
    <p><strong>${locale.code}:</strong> <code>${userCode}</code></p>
    <form method="post" action="/auth/login">
      <input type="hidden" name="user_code" value="${userCode}">
      <label>${locale.username}<input name="username" type="email" autocomplete="username" required maxlength="320"></label>
      <label>${locale.password}<input name="password" type="password" autocomplete="current-password" required maxlength="1024"></label>
      <button type="submit">${failed ? locale.retry : locale.signIn}</button>
    </form>`)
}

/** Renders the explicit device-consent step after account authentication. */
export function confirmationPage(userCode: string, acceptLanguage: string | undefined): string {
  const locale = isChinese(acceptLanguage) ? copy.zh : copy.en
  return document(locale.confirm, `<h1>${locale.confirm}</h1><p>${locale.return}</p>
    <p><strong>${locale.code}:</strong> <code>${userCode}</code></p>
    <form method="post" action="/auth/authorize">
      <input type="hidden" name="user_code" value="${userCode}">
      <button type="submit">${locale.approve}</button>
    </form>`)
}

/** Renders a localized invalid-or-expired device-code page. */
export function invalidDevicePage(acceptLanguage: string | undefined): string {
  const locale = isChinese(acceptLanguage) ? copy.zh : copy.en
  return document(locale.title, `<h1>${locale.title}</h1><p>${locale.invalid}</p>`)
}

function document(title: string, content: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title}</title><style>
    body{font:16px system-ui,sans-serif;margin:0;background:#f4f5f7;color:#17191f}main{box-sizing:border-box;max-width:480px;margin:8vh auto;padding:32px;background:white;border-radius:16px;box-shadow:0 8px 32px #15192718}h1{font-size:24px}label{display:block;margin:18px 0}input{box-sizing:border-box;display:block;width:100%;padding:11px;margin-top:6px;border:1px solid #aaa;border-radius:8px;font:inherit}button{padding:11px 18px;border:0;border-radius:8px;background:#cc6c48;color:white;font:inherit;cursor:pointer}.error{color:#a21d2f}code{font-size:1.05em}
    </style></head><body><main>${content}</main></body></html>`
}
