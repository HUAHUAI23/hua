/** 自启服务只执行已安装的入口。macOS 的系统守护进程固定以安装用户运行。 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

const home = homedir()
const bin = join(home, '.local/bin/hua-web')
const service = 'hua-web.service'
const label = 'org.hua.web.' + process.getuid()
const mac = process.platform === 'darwin'
const path = mac ? `/Library/LaunchDaemons/${label}.plist` : join(home, '.config/systemd/user', service)
const marker = '# hua-web managed service'
const run = (program, ...args) => execFileSync(program, args, { stdio: 'inherit' })
const system = (...args) => run('systemctl', '--user', ...args)
const sudo = (...args) => run('/usr/bin/sudo', ...args)

function xml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function unit() {
  const exe = bin.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', '$$$$')
  return `${marker}
[Unit]
Description=hua Web
[Service]
ExecStart="${exe}" start
UMask=0077
[Install]
WantedBy=default.target
`
}

function plist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- ${marker} -->
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>UserName</key><string>${xml(userInfo().username)}</string>
<key>EnvironmentVariables</key><dict><key>HOME</key><string>${xml(home)}</string></dict>
<key>WorkingDirectory</key><string>${xml(home)}</string>
<key>ProgramArguments</key><array><string>${xml(bin)}</string><string>start</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
`
}

/**
 * @param {'enable'|'disable'} action 开启或取消本用户的自启项。
 */
export function autostart(action) {
  if (!['enable', 'disable'].includes(action)) throw new Error('用法：hua-web autostart enable|disable')
  if (/[\r\n]/.test(home)) throw new Error('用户目录中不能包含换行符')
  const present = existsSync(path)
  if (present && !readFileSync(path, 'utf8').includes(marker)) throw new Error(`请先处理已有的同名服务文件 ${path}`)
  if (action === 'disable') {
    if (!present) return
    if (mac) {
      // 已经手动卸载的作业不在系统域中。
      const job = 'system/' + label
      const result = spawnSync('/bin/launchctl', ['print', job], { stdio: 'ignore' })
      if (result.error) throw result.error
      if (result.status === 0) sudo('/bin/launchctl', 'bootout', job)
      else if (result.status !== 113) throw new Error('无法确认 launchd 作业状态，已保留自启配置')
      sudo('/bin/rm', path)
    } else {
      system('disable', '--now', service)
      rmSync(path)
      system('daemon-reload')
    }
    return
  }
  if (mac) {
    if (present) throw new Error('已存在自启项，如需重新加载请先执行 autostart disable')
    const temp = mkdtempSync(join(tmpdir(), 'hua-web-'))
    try {
      const source = join(temp, 'service.plist')
      writeFileSync(source, plist())
      sudo('/usr/bin/install', '-o', 'root', '-g', 'wheel', '-m', '644', source, path)
      sudo('/bin/launchctl', 'bootstrap', 'system', path)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  } else {
    mkdirSync(join(home, '.config/systemd/user'), { recursive: true })
    if (!present) writeFileSync(path, unit(), { flag: 'wx' })
    run('loginctl', 'enable-linger', userInfo().username)
    system('daemon-reload')
    system('enable', '--now', service)
  }
}
