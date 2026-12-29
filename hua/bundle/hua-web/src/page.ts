/** 登录在加载应用和客户端插件之前完成。表单只渲染本地文案和随机的防伪码。 */
import type { StorageStatus } from '@hua/credentials-keychain'
import type { ServerResponse } from 'node:http'
import { passwordHint } from './password.ts'

const headings = {
  setup: '设置访问密码',
  login: '登录 hua',
  account: '密码与设备',
}

function field(name: string, label: string, current = false): string {
  return `<label>${label}<input type="password" name="${name}" autocomplete="${current ? 'current-password' : 'new-password'}" required></label>`
}

function button(action: string, label: string): string {
  return `<button name="action" value="${action}">${label}</button>`
}

const fileProtection = '主密钥单独保存在服务器的 ~/.config/hua-web/master.key，目录权限 0700，文件权限 0600。只保护单独泄露的密文，无法抵御同一系统用户、管理员或两份文件同时泄露。'
const protection: Record<StorageStatus, { summary: string; details: string }> = {
  keychain: {
    summary: '系统钥匙串保管主密钥，首次保存时请在服务器上允许访问。',
    details: '模型密钥在服务器上加密保存。请保持系统钥匙串解锁，换机后如无法访问原钥匙串，需重新填写密钥。',
  },
  consent: {
    summary: '服务器没有系统钥匙串，请安装后刷新，或同意把主密钥保存为文件。',
    details: fileProtection,
  },
  file: {
    summary: '已启用文件主密钥，请将它与加密数据分开备份。',
    details: fileProtection,
  },
  desktop: {
    summary: '这个数据目录的密钥由桌面版保存，请在本版本使用单独的数据目录。',
    details: '请停止服务并更换 HUA_HOME，保留原目录中的文件。',
  },
  unavailable: {
    summary: '无法确认密钥的保存方式，请检查服务器设置后刷新。',
    details: '请检查用户总线、钥匙串授权、访问工具和同名主密钥文件。',
  },
  recovery: {
    summary: '暂时无法读取密钥，请解锁钥匙串或恢复原主密钥后刷新。',
    details: '请保留原密文和来源记录，检查钥匙串服务与授权。使用文件主密钥时，请恢复原文件和权限。' + fileProtection,
  },
}

// 登录前不能请求应用资源。复用设计稿 mark.svg 的花瓣，保持页面无脚本、无外部资源。
const petal = 'M26 6a20 20 0 0 1 20 20v20H26a20 20 0 0 1 0-40Z'
const brand = `<div class="brand"><svg aria-hidden="true" viewBox="0 0 100 100" width="32" height="32">
<path d="${petal}"/><path class="accent" transform="translate(5 -5) rotate(90 50 50)" d="${petal}"/>
<path transform="rotate(180 50 50)" d="${petal}"/><path transform="rotate(270 50 50)" d="${petal}"/></svg>hua</div>`

// 与 ui-brand 的暖色主题一致，登录前跟随系统外观。
const styles = `
  :root {
    color-scheme: light dark; font: 15px/1.6 system-ui, sans-serif;
    --base: #faf9f6; --panel: #fff; --ink: #1f1e1b; --muted: #66635b; --border: #dedbd3;
    --hover: #eeebe3; --primary-hover: #383631; --on-primary: #fff; --mark: var(--ink); --petal: #e0452c;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --base: #252421; --panel: #302f2b; --ink: #f6f3ec; --muted: #c4bfb4; --border: #504d46;
      --hover: #383630; --primary-hover: #e6e2d9; --on-primary: #1f1e1b; --mark: #faf9f6; --petal: #ff6a4d;
    }
  }
  * { box-sizing: border-box }
  body { margin: 0; display: grid; place-items: center; min-height: 100dvh; background: var(--base); color: var(--ink) }
  main { width: min(420px, 92vw); padding-block: 32px; overflow-wrap: anywhere }
  .account { width: min(840px, 92vw) }
  header, .brand { display: flex; align-items: center; gap: 10px }
  header { justify-content: space-between; margin: 0 0 20px }
  .brand { font-size: 26px; font-weight: 600; letter-spacing: -.04em }
  svg { fill: var(--mark) }
  .accent { fill: var(--petal) }
  .columns, aside { display: grid; gap: 16px; align-content: start }
  @media (min-width: 820px) { .columns { grid-template-columns: 1fr 1fr; align-items: start } }
  section { padding: clamp(20px, 4vw, 28px); border-radius: 14px; border: 1px solid var(--border); background: var(--panel) }
  h1, h2 { font-size: 24px; font-weight: 600; line-height: 1.4; margin: 0 }
  .account h1, main > p { margin-bottom: 16px }
  h2 { font-size: 18px }
  p, details { font-size: 14px; color: var(--muted); margin: 8px 0 0 }
  footer { margin: 16px 4px; color: var(--muted); font-size: 13px }
  label { display: block; margin-top: 16px; font-size: 14px; color: var(--ink) }
  input, button { width: 100%; font: inherit; padding: 10px 14px; border: 1px solid var(--border); color: var(--ink) }
  input { margin-top: 6px; background: var(--base); border-radius: 16px }
  input[type=checkbox] { width: auto; margin: 0 8px 0 0 }
  summary, a { cursor: pointer; color: var(--ink); text-underline-offset: 3px }
  button { cursor: pointer; margin-top: 14px; border-radius: 8px; background: var(--panel) }
  button:hover { background: var(--hover) }
  .primary button { margin-top: 22px; background: var(--ink); color: var(--on-primary); border-color: transparent }
  .primary button:hover { background: var(--primary-hover) }
  :focus-visible { outline: 2px solid var(--ink); outline-offset: 2px }
  [role=alert] { margin: 0 0 16px; padding: 12px 16px; background: var(--hover); border-radius: 8px; color: var(--ink) }
`

/**
 * @param response - 当前请求的响应。
 * @param mode - 首次设密、登录或管理已登录设备。
 * @param csrf - 只含十六进制字符的防伪码。
 * @param insecure - 是否为非回环明文访问。
 * @param status - 当前操作的 HTTP 状态。
 * @param message - 固定提示文案。
 * @param storage - 仅向已登录的所有者显示的模型密钥保存方式。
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
<title>${headings[mode]} · hua</title><style>${styles}</style></head>
<body><main class="${account ? 'account' : ''}">
<header>${brand}${account ? '<a href="/">返回 hua</a>' : ''}</header>
${account ? `<h1>${headings.account}</h1>` : ''}
${insecure ? `<p role="alert">${warning}</p>` : ''}
<p>助手的文件读写、命令和电脑操作作用于部署 hua 的电脑。请确认你有权操作这台电脑。</p>
${message ? `<p role="alert">${message}</p>` : ''}
${account ? '<div class="columns">' : ''}
<section class="primary">
${account ? '<h2>修改密码</h2>' : `<h1>${headings[mode]}</h1>`}
${form(fields)}
</section>
${account ? `<aside><section><h2>登录设备</h2>${form(button('revoke', '退出其他设备') + button('logout', '退出当前设备'))}</section>` : ''}
${account && storage ? `<section><h2>模型密钥的保存方式</h2><p>${protection[storage].summary}</p>
<details><summary>详细说明</summary><p>${protection[storage].details}</p></details>` : ''}
${account && storage === 'consent' ? '<p>同一系统用户和管理员也能读取文件，请只在可信的服务器上使用。</p>' + form(button('enable-file', '同意使用文件主密钥')) : ''}
${account && storage === 'recovery' ? `<details><summary>放弃已保存的密钥，重新设置</summary>
<p>仅在找不回主密钥时使用。旧凭据会改名留存。模型密钥和一起保存的 MCP 服务密钥都需重新填写。画布、会话和素材不变。</p>
${form(field('current', '重新输入登录密码', true)
  + '<label><input type="checkbox" name="discard" value="yes" required>我确认放弃已保存的密钥</label>'
  + button('reset-credentials', '确认重新设置'))}</details>` : ''}
${account && storage ? '</section>' : ''}
${account ? '</aside></div>' : '<footer>服务重启后请重新登录。登录后可在 /auth 管理密码、设备和模型密钥的保存方式。</footer>'}
</main></body></html>`)
}
