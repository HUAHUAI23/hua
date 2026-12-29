import { createHash } from 'node:crypto'
import type { AuthError } from './errors.ts'
import type { AuthService } from './service.ts'

const copy = {
  en: {
    lang: 'en',
    web: 'Sign in to Hua Web',
    enter: 'Enter the code shown in your own Hua settings.',
    webLead: 'Sign in to review this Hua Web request.',
    risk: 'This server will have access to your membership and credits. Check the code and time. Decline if you did not start this sign-in yourself or someone else sent you the code.',
    account: 'Cloud account:', device: 'Device:', requested: 'Requested:',
    webDevice: 'Hua Web', shortCode: 'Short code', beijing: 'Beijing time', justNow: 'Just now',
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
    account: '云端账号：', device: '设备：', requested: '申请时间：',
    webDevice: 'Hua 网页版', shortCode: '短码', beijing: '北京时间', justNow: '刚刚',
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

// The server supplies the initial age so an incorrect browser clock cannot make an old request look new.
const timeScript = `const time = document.querySelector('time')
const lang = document.documentElement.lang
const requested = new Date(time.dateTime).toLocaleString(lang, {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short'
})
const relative = new Intl.RelativeTimeFormat(lang)
const start = performance.now() - Number(time.dataset.age)
function updateTime() {
  const age = Math.max(0, performance.now() - start)
  const minutes = Math.floor(age / 60000)
  const ago = minutes ? relative.format(-minutes, 'minute') : time.dataset.now
  time.textContent = requested + ' · ' + ago
  setTimeout(updateTime, 60000 - age % 60000)
}
updateTime()`

function scriptPolicy(script: string) {
  return `script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'`
}

/** Allow only the static submit handler on pages with the SMS form. */
export const sendScriptPolicy = scriptPolicy(sendScript)
/** Only web consent pages need the local time formatter. */
export const timeScriptPolicy = scriptPolicy(timeScript)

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
  return document(locale, poll ? locale.web : locale.title, `<p>${poll ? locale.webLead : locale.lead}</p>${deviceCode(locale, userCode, poll)}${message}${methods}`)
}

/** The challenge id and device code are validated identifiers. Never echo the phone or submitted codes. */
export function smsPage(userCode: string, acceptLanguage: string | undefined, challengeId: string, purpose: 'login' | 'register', error?: AuthError, poll = false): string {
  const locale = language(acceptLanguage)
  const registration = purpose === 'register'
    ? `<label><input type="checkbox" name="confirm_registration" value="true" required> ${locale.registration}</label>`
    : ''
  return document(locale, locale[purpose], `${deviceCode(locale, userCode, poll)}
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
      <label>${locale.shortCode}<input name="user_code" autocomplete="off" maxlength="9" required></label>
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

type PollDetails = Awaited<ReturnType<AuthService['pollConfirmation']>>
const platforms = new Map([['linux', 'Linux'], ['windows', 'Windows'], ['macos', 'macOS']])

function pollDetails(locale: Locale, web: PollDetails) {
  const system = platforms.get(web.platform) ?? web.platform
  const fallback = new Date(web.time).toLocaleString(locale.lang, {
    timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'medium',
  })
  return `<dl>
    <div><dt>${locale.account}</dt><dd><bdi>${escapeText(web.account)}</bdi></dd></div>
    <div><dt>${locale.device}</dt><dd>${locale.webDevice} · ${escapeText(system)} · ${escapeText(web.deviceSuffix)}</dd></div>
    <div><dt>${locale.requested}</dt><dd><time datetime="${web.time}" data-age="${web.ageMs}" data-now="${locale.justNow}">${fallback} ${locale.beijing}</time></dd></div>
  </dl><script>${timeScript}</script><p>${locale.risk}</p>`
}

/** Renders the explicit device-consent step after account authentication. */
export function confirmationPage(userCode: string, acceptLanguage: string | undefined, web?: PollDetails): string {
  const locale = language(acceptLanguage)
  const details = web ? pollDetails(locale, web) : `<p>${locale.return}</p>`
  return document(locale, locale.confirm, `${details}${deviceCode(locale, userCode, !!web)}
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

function deviceCode(locale: Locale, userCode: string, poll = false) {
  return `<p class="code"><strong>${poll ? locale.shortCode : locale.code}</strong> <code>${userCode}</code></p>`
}

// Same geometry as hua/docs/design/logo/mark.svg, embedded for the standalone CSP-restricted pages.
const petal = 'M26 6a20 20 0 0 1 20 20v20H26a20 20 0 0 1 0-40Z'
const brand = `<div class="brand"><svg aria-hidden="true" width="32" height="32" viewBox="0 0 100 100">
  <path d="${petal}"/><path class="accent" transform="translate(5 -5) rotate(90 50 50)" d="${petal}"/>
  <path transform="rotate(180 50 50)" d="${petal}"/><path transform="rotate(270 50 50)" d="${petal}"/>
</svg>hua</div>`

function document(locale: Locale, title: string, content: string) {
  return `<!doctype html><html lang="${locale.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title}</title><style>
    :root {
      color-scheme:light;--base:#faf9f6;--panel:#fff;--ink:#1f1e1b;--secondary:#66635b;--border:#dedbd3;
      --on-primary:#fff;--hover:#383631;--tint:#eeebe3;--link:#2a56b4;--error:#982d2d;--mark:#1f1e1b;--accent:#e0452c
    }
    @media (prefers-color-scheme:dark) {
      :root {
        color-scheme:dark;--base:#252421;--panel:#302f2b;--ink:#f6f3ec;--secondary:#c4bfb4;--border:#504d46;
        --on-primary:#1f1e1b;--hover:#e6e2d9;--tint:#3b3933;--link:#b8d0ff;--error:#ffb6ae;--mark:#faf9f6;--accent:#ff6a4d
      }
    }
    *{box-sizing:border-box}
    body{margin:0;display:grid;place-items:center;min-height:100dvh;padding:16px;font:15px/1.6 system-ui,sans-serif;background:var(--base);color:var(--ink)}
    main{width:min(500px,100%);min-width:0;padding:clamp(20px,5vw,32px);border:1px solid var(--border);border-radius:14px;background:var(--panel);overflow-wrap:anywhere}
    .brand{display:flex;align-items:center;gap:9px;font-size:22px;font-weight:600;margin-bottom:24px}
    svg{fill:var(--mark)}.accent{fill:var(--accent)}
    h1{font-size:24px;line-height:1.35;font-weight:600;margin:0}
    p{margin:12px 0 0;color:var(--secondary)}
    dl,.code{margin:20px 0 0;padding:14px 16px;background:var(--base);border-radius:12px}
    dl{display:grid;gap:10px;font-size:14px}
    dl div{display:grid;grid-template-columns:7em minmax(0,1fr);gap:4px}
    :lang(zh) dl div{grid-template-columns:5em minmax(0,1fr)}
    dt{color:var(--secondary)}dd{margin:0;font-variant-numeric:tabular-nums}
    .code{display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:8px}
    strong{font-weight:400}code{font:600 19px/1.4 ui-monospace,monospace;letter-spacing:.08em;color:var(--ink)}
    form{margin-top:20px}label{display:block;margin:16px 0;font-size:14px}
    input:not([type=radio],[type=checkbox],[type=hidden]){display:block;width:100%;padding:10px 14px;margin-top:6px;border:1px solid var(--border);border-radius:16px;color:var(--ink);background:var(--panel);font:inherit;font-size:16px}
    button{width:100%;padding:10px 16px;border:0;border-radius:8px;background:var(--ink);color:var(--on-primary);font:inherit;font-weight:600;cursor:pointer}
    button:disabled{opacity:.6;cursor:wait}
    .actions{display:flex;flex-wrap:wrap;gap:12px}
    .actions button{flex:1 1 9em}
    .actions button[formaction]{background:var(--panel);color:var(--ink);border:1px solid var(--border)}
    @media (hover:hover) {
      button:hover:enabled{background:var(--hover)}
      .actions button[formaction]:hover{background:var(--tint)}
    }
    :focus-visible{outline:2px solid var(--link);outline-offset:3px}
    img{display:block;max-width:100%}details{border-top:1px solid var(--border);margin-top:24px;padding-top:18px}
    .choice{display:inline-block;margin:0 12px 0 0}input{margin-left:0;accent-color:var(--ink)}
    summary,.choice{cursor:pointer}a,summary{color:var(--link)}.error{color:var(--error)}
    </style></head><body><main>${brand}<h1>${title}</h1>${content}</main></body></html>`
}
