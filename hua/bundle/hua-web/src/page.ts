/** 登录在加载应用和客户端插件之前完成。表单只渲染本地文案和随机的防伪码。 */
import type { StorageStatus } from '@hua/credentials-keychain'
import type { ServerResponse } from 'node:http'
import { passwordHint } from './password.ts'

const headings = {
  setup: '设置访问密码',
  login: '登录 Hua',
  account: '密码与设备',
}

function field(name: string, label: string, current = false): string {
  return `<label>${label}<input type="password" name="${name}" autocomplete="${current ? 'current-password' : 'new-password'}" required></label>`
}

function button(action: string, label: string): string {
  return `<button name="action" value="${action}">${label}</button>`
}

const fileProtection = '主密钥单独存放在服务器的 ~/.config/hua-web/master.key，权限为 0600。只保护单独泄露的密文，无法抵御同一系统用户、管理员或两份文件同时泄露。'
const protection: Record<StorageStatus, string> = {
  keychain: '凭据加密保存在服务器上，主密钥由系统钥匙串保管。首次保存时请在服务器上允许访问。',
  consent: '服务器没有系统钥匙串服务。可以先安装钥匙串服务再刷新，或同意使用文件主密钥。' + fileProtection,
  file: '已启用文件主密钥。' + fileProtection,
  desktop: '这个数据目录的密钥由桌面版保存，请在本版本使用单独的数据目录。',
  unavailable: '无法确认凭据保护方式。请检查服务器的用户总线、钥匙串授权、访问工具和同名主密钥文件，恢复后重试。',
  recovery: '无法验证凭据保护。请检查服务器的钥匙串服务并解锁授权，或恢复原主密钥和权限（目录 0700、文件 0600）。请保留原密文与来源记录，恢复后刷新。',
}

const styles = `
  :root { color-scheme: light dark; font: 1rem/1.6 system-ui, sans-serif }
  body { margin: 0; display: grid; place-items: center; min-height: 100dvh }
  main { width: min(23rem, 86vw); padding-block: 2rem }
  .brand { font-size: 1rem; font-weight: 500; letter-spacing: .06em }
  .brand, p { color: color-mix(in srgb, CanvasText 76%, Canvas) }
  h1 { font-size: 1.6rem; font-weight: 500; margin: .2em 0 }
  p { font-size: .9rem; margin: .6rem 0 1.2rem }
  label, a { display: block; margin-top: .8rem }
  input, button { box-sizing: border-box; width: 100%; font: inherit; padding: .55rem .75rem }
  input, button { border-radius: .5rem; border: 1px solid color-mix(in srgb, CanvasText 32%, Canvas) }
  input { margin-top: .25rem; background: Canvas; color: CanvasText }
  input[type=checkbox] { width: auto; margin: 0 .5rem 0 0 }
  summary { cursor: pointer; font-weight: 500 }
  button { background: Canvas; color: CanvasText }
  main > form:first-of-type button { background: CanvasText; color: Canvas }
  button:hover { box-shadow: 0 0 0 2px color-mix(in srgb, CanvasText 30%, Canvas) }
  a { color: CanvasText }
  button { cursor: pointer; margin-top: 1rem }
  [role=alert] { font-weight: 500; padding: .6rem; outline: 1px solid currentColor }
`

/**
 * @param response - 当前请求的响应。
 * @param mode - 首次设密、登录或管理已登录设备。
 * @param csrf - 只含十六进制字符的防伪码。
 * @param insecure - 是否为非回环明文访问。
 * @param status - 当前操作的 HTTP 状态。
 * @param message - 固定提示文案。
 * @param storage - 仅向已登录的所有者显示的凭据保护方式。
 */
export function renderPage(response: ServerResponse, mode: keyof typeof headings, csrf: string, insecure: boolean, status = 200, message = '', storage?: StorageStatus): void {
  const form = (body: string) => `<form method="post" action="/auth"><input type="hidden" name="csrf" value="${csrf}">${body}</form>`
  const login = mode === 'login'
  const account = mode === 'account'
  const submit = account ? button('change', '修改密码并退出其他设备') : button('setup', '设置密码并进入')
  const fields = login ? field('password', '密码', true) + button('login', '登录') : [
    `<p>${passwordHint}</p>`,
    account ? field('current', '当前密码', true) : '',
    field('password', '新密码'),
    field('confirm', '再次输入新密码'),
    submit,
  ].join('')
  const warning = '此连接未加密，密码和登录凭据可能被窃取。请改用 HTTPS 或 SSH 转发'
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${headings[mode]} · Hua</title><style>${styles}</style></head>
<body><main><div class="brand">Hua</div><h1>${headings[mode]}</h1>
${insecure ? `<p role="alert">${warning}</p>` : ''}
${account ? '<a href="/">返回 Hua</a>' : '<p>登录状态仅保存在服务器内存中，服务重启后请重新登录。登录后访问 /auth 可查看凭据保护、修改密码或退出其他设备。</p>'}
<p>助手的文件读写、命令和电脑操作作用于部署 hua 的电脑。请确认你有权操作这台电脑。</p>
${message ? `<p role="alert">${message}</p>` : ''}
${form(fields)}
${account ? form(button('revoke', '退出其他设备') + button('logout', '退出当前设备')) : ''}
${account && storage ? `<h2>凭据保护</h2><p>${protection[storage]}</p>` : ''}
${account && storage === 'consent' ? form(button('enable-file', '同意使用文件主密钥')) : ''}
${account && storage === 'recovery' ? `<details><summary>放弃已保存的密钥，重新设置</summary>
<p>仅在找不回主密钥时使用。旧凭据会改名留存。模型密钥和一起保存的 MCP 服务密钥都需重新填写。画布、会话和素材不变。</p>
${form(field('current', '重新输入登录密码', true)
  + '<label><input type="checkbox" name="discard" value="yes" required>我确认放弃已保存的密钥</label>'
  + button('reset-credentials', '确认重新设置'))}</details>` : ''}
</main></body></html>`)
}
