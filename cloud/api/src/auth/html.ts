import { createHash } from 'node:crypto'
import type { AuthError } from './errors.ts'

const copy = {
  en: {
    lang: 'en',
    web: 'Sign in to Hua Web',
    enter: 'Enter the code shown in your own Hua settings.',
    webLead: 'Sign in to review this Hua Web request.',
    risk: 'This server will have access to your membership and credits. Check the code and time. Decline if you did not start this sign-in yourself or someone else sent you the code.',
    details: 'Account · Device · Requested at (UTC)',
    done: 'Device authorized',
    back: 'Return to Hua Web.',
    title: 'Authorize Hua desktop',
    lead: 'Sign in to your Hua account to authorize this desktop.',
    code: 'Device code',
    username: 'Email address',
    password: 'Password',
    passwordLogin: 'Sign in with a password',
    phone: 'Phone number with country code',
    mainlandPhone: 'Mainland China mobile number',
    captcha: 'Security verification code',
    login: 'Sign in by SMS',
    register: 'Create an account',
    send: 'Send SMS code',
    sending: 'Sending…',
    smsCode: 'Six-digit SMS code',
    registration: 'I confirm that I want to create a personal account.',
    restart: 'Request a new code or change sign-in method',
    invalidSms: 'The code is incorrect or expired. Try again or request a new code.',
    invalidRequest: 'Check the phone number and verification code, then try again.',
    invalidRegistration: 'Confirm registration for a new number. If you already have an account, sign in instead.',
    limited: (seconds: number) => `Too many attempts. Try again in ${seconds} seconds.`,
    unavailable: 'SMS is temporarily unavailable. Try again later or sign in with a password.',
    signIn: 'Continue',
    confirm: 'Authorize this device?',
    approve: 'Authorize device',
    deny: 'Decline',
    denied: 'Device access declined',
    afterDenial: 'Return to Hua on your desktop. To sign in, start again with a new device code.',
    return: 'Only authorize if this code matches the one shown on your desktop.',
    invalid: 'This device code is invalid or has expired. Return to Hua and start again.',
    failed: 'The email address or password is incorrect.',
    retry: 'Try again',
  },
  zh: {
    lang: 'zh-CN',
    web: '登录 Hua 网页版',
    enter: '请输入你本人在 Hua 设置中看到的短码。',
    webLead: '登录云端账号后，请核对发起申请的设备。',
    risk: '授权后，这台部署机可使用你的会员和额度。请核对短码和时间。若非本人刚刚发起，或短码来自他人，请拒绝。',
    details: '云端账号 · 设备名称 · 申请时间（UTC）',
    done: '设备已授权',
    back: '请返回 Hua 网页版。',
    title: '授权 Hua 桌面端',
    lead: '登录 Hua 账号以授权这台桌面设备。',
    code: '设备代码',
    username: '邮箱',
    password: '密码',
    passwordLogin: '使用密码登录',
    phone: '手机号（含国家或地区代码）',
    mainlandPhone: '中国大陆手机号',
    captcha: '图形验证码',
    login: '短信登录',
    register: '注册账号',
    send: '发送短信验证码',
    sending: '发送中…',
    smsCode: '六位短信验证码',
    registration: '我确认要创建个人账号。',
    restart: '重新获取验证码或更换登录方式',
    invalidSms: '验证码错误或已过期，请重试或重新获取验证码。',
    invalidRequest: '请检查手机号和图形验证码后重试。',
    invalidRegistration: '新手机号请确认注册。已有账号请直接登录。',
    limited: (seconds: number) => `操作过于频繁，请在 ${seconds} 秒后重试。`,
    unavailable: '短信服务暂时不可用，请稍后重试或使用密码登录。',
    signIn: '继续',
    confirm: '授权这台设备？',
    approve: '授权设备',
    deny: '拒绝授权',
    denied: '已拒绝设备授权',
    afterDenial: '请返回 Hua 桌面端。如需登录，请重新获取设备代码。',
    return: '请核对桌面端显示的设备代码，确认一致后再授权。',
    invalid: '设备代码无效或已过期。请返回 Hua 重新开始。',
    failed: '邮箱或密码不正确。',
    retry: '重试',
  },
} as const

type Locale = typeof copy.en | typeof copy.zh

function language(acceptLanguage: string | undefined): Locale {
  return acceptLanguage?.toLowerCase().startsWith('zh') ? copy.zh : copy.en
}

function smsError(locale: Locale, error: AuthError, verifying: boolean) {
  let message: string = locale.unavailable
  if (error.retryAfterSeconds) message = locale.limited(error.retryAfterSeconds)
  else if (error.code === 'HUA_AUTH_SMS_INVALID') message = locale.invalidSms
  else if (error.code === 'HUA_AUTH_BAD_REQUEST') message = verifying ? locale.invalidRegistration : locale.invalidRequest
  return `<p class="error" role="alert">${message}</p>`
}

interface LoginOptions {
  poll?: boolean
  sms: boolean
  failure?: 'password' | 'unavailable' | AuthError | undefined
  captchaId?: string
  captchaPng?: string
}

const sendScript = `const form = document.getElementById('send-sms')
const send = form.querySelector('button')
const label = send.textContent
form.addEventListener('submit', event => {
  if (send.disabled) return event.preventDefault()
  send.disabled = true
  send.textContent = send.dataset.sending
})
window.addEventListener('pageshow', event => {
  if (!event.persisted) return
  send.disabled = false
  send.textContent = label
})`

/** Allow only the static submit handler on pages with the SMS form. */
export const sendScriptPolicy = `script-src 'sha256-${createHash('sha256').update(sendScript).digest('base64')}'`

/** Offer SMS only when a provider is configured. Keep the password form usable after either method fails. */
export function loginPage(userCode: string, acceptLanguage: string | undefined, { poll, sms, failure, captchaId, captchaPng }: LoginOptions): string {
  const locale = language(acceptLanguage)
  const password = `<form method="post" action="/auth/login">
      <input type="hidden" name="user_code" value="${userCode}">
      <label>${locale.username}<input name="username" type="email" autocomplete="username" required maxlength="320"></label>
      <label>${locale.password}<input name="password" type="password" autocomplete="current-password" required maxlength="1024"></label>
      <button type="submit">${failure === 'password' ? locale.retry : locale.signIn}</button>
    </form>`
  const message = typeof failure === 'string' ? `<p class="error" role="alert">${failure === 'password' ? locale.failed : locale.unavailable}</p>`
    : failure ? smsError(locale, failure, false) : ''
  const fallback = failure === 'unavailable' ? password : `<p>${locale.unavailable}</p>${password}`
  const methods = sms ? `<form id="send-sms" method="post" action="/auth/sms/code">
      <input type="hidden" name="user_code" value="${userCode}">
      <label class="choice"><input type="radio" name="purpose" value="login" checked> ${locale.login}</label>
      <label class="choice"><input type="radio" name="purpose" value="register"> ${locale.register}</label>
      <label>${captchaPng ? locale.mainlandPhone : locale.phone}<input name="phone" type="tel" autocomplete="tel" placeholder="+86…" pattern="${captchaPng ? '([+]86)?1[3-9][0-9]{9}' : '[+][1-9][0-9]{7,14}'}" required></label>
      ${captchaPng ? `<input type="hidden" name="captcha_id" value="${captchaId}"><img alt="${locale.captcha}" src="data:image/png;base64,${captchaPng}">` : ''}
      <label>${locale.captcha}<input name="captcha" autocomplete="off" required></label>
      <button type="submit" data-sending="${locale.sending}">${locale.send}</button>
    </form>
    <script>${sendScript}</script>
    <details${failure === 'password' ? ' open' : ''}><summary>${locale.passwordLogin}</summary>${password}</details>` : fallback
  return document(locale, poll ? locale.web : locale.title, `<p>${poll ? locale.webLead : locale.lead}</p>${deviceCode(locale, userCode)}${message}${methods}`)
}

/** The challenge id and device code are validated identifiers. Never echo the phone or submitted codes. */
export function smsPage(userCode: string, acceptLanguage: string | undefined, challengeId: string, purpose: 'login' | 'register', error?: AuthError, poll = false): string {
  const locale = language(acceptLanguage)
  const registration = purpose === 'register'
    ? `<label><input type="checkbox" name="confirm_registration" value="true" required> ${locale.registration}</label>`
    : ''
  return document(locale, locale[purpose], `${deviceCode(locale, userCode)}
    ${error ? smsError(locale, error, true) : ''}
    <form method="post" action="/auth/sms/verify">
      <input type="hidden" name="user_code" value="${userCode}">
      <input type="hidden" name="challenge_id" value="${challengeId}">
      <input type="hidden" name="purpose" value="${purpose}">
      <label>${locale.smsCode}<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required></label>
      ${registration}
      <button type="submit">${locale.signIn}</button>
    </form>
    <p><a href="${poll ? '/auth/device' : '/auth/authorize?user_code=' + userCode}">${locale.restart}</a></p>`)
}

export function enterDevicePage(languageHeader: string | undefined, error?: 'invalid' | number) {
  const locale = language(languageHeader)
  const message = typeof error === 'number' ? locale.limited(error) : error ? locale.invalid : ''
  return document(locale, locale.web, `<p>${locale.enter}</p>
    ${message ? `<p class="error" role="alert">${message}</p>` : ''}
    <form method="post" action="/auth/device">
      <label>${locale.code}<input name="user_code" autocomplete="off" maxlength="9" required></label>
      <button type="submit">${locale.signIn}</button>
    </form>`)
}

export function pollResultPage(languageHeader: string | undefined, approved: boolean) {
  const locale = language(languageHeader)
  return document(locale, approved ? locale.done : locale.denied, `<p>${locale.back}</p>`)
}

function escapeText(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/** Renders the explicit device-consent step after account authentication. */
export function confirmationPage(userCode: string, acceptLanguage: string | undefined,
  web?: { account: string; name: string; time: string; consent: string }): string {
  const locale = language(acceptLanguage)
  const details = web
    ? `<p>${locale.details}</p><p><bdi>${escapeText(web.account)}</bdi><br>${escapeText(web.name)}<br>${web.time.replace('T', ' ').slice(0, 19)} UTC</p><p>${locale.risk}</p>`
    : `<p>${locale.return}</p>`
  return document(locale, locale.confirm, `${details}${deviceCode(locale, userCode)}
    <form class="actions" method="post" action="/auth/authorize">
      <input type="hidden" name="user_code" value="${userCode}">
      ${web ? `<input type="hidden" name="consent" value="${web.consent}">` : ''}
      <button type="submit">${locale.approve}</button>
      <button type="submit" formaction="/auth/deny">${locale.deny}</button>
    </form>`)
}

/** Ends the browser flow without a desktop callback. */
export function deniedDevicePage(acceptLanguage: string | undefined): string {
  const locale = language(acceptLanguage)
  return document(locale, locale.denied, `<p>${locale.afterDenial}</p>`)
}

/** Renders a localized invalid-or-expired device-code page. */
export function invalidDevicePage(acceptLanguage: string | undefined): string {
  const locale = language(acceptLanguage)
  return document(locale, locale.title, `<p>${locale.invalid}</p>`)
}

function deviceCode(locale: Locale, userCode: string) {
  return `<p><strong>${locale.code}:</strong> <code>${userCode}</code></p>`
}

function document(locale: Locale, title: string, content: string): string {
  return `<!doctype html><html lang="${locale.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title}</title><style>
    body{font:16px system-ui,sans-serif;margin:0;background:#f4f5f7;color:#17191f}
    main{box-sizing:border-box;max-width:480px;margin:5vh auto;padding:clamp(20px,5vw,32px);background:white;border-radius:16px;box-shadow:0 8px 32px #15192718}
    h1{font-size:24px;margin-top:0}label{display:block;margin:18px 0}
    input:not([type=radio],[type=checkbox],[type=hidden]){box-sizing:border-box;display:block;width:100%;padding:11px;margin-top:6px;border:1px solid #aaa;border-radius:8px;font:inherit}
    button{padding:11px 18px;border:0;border-radius:8px;background:#a74929;color:white;font:inherit;cursor:pointer}
    button:disabled{background:#665e5b;cursor:wait}
    .actions{display:flex;flex-wrap:wrap;gap:12px}
    .actions button[formaction]{background:#f4f5f7;color:#17191f}
    img{display:block;max-width:100%}details{border-top:1px solid #ddd;margin-top:24px;padding-top:18px}
    .choice{display:inline-block;margin:6px 12px 0 0}input{margin-left:0;accent-color:#a74929}
    summary,.choice{cursor:pointer}a,summary{color:#873a20}.error{color:#a21d2f}code{font-size:1.05em}
    </style></head><body><main><h1>${title}</h1>${content}</main></body></html>`
}
