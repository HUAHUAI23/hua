/** Host restrictions on native application identities, independent of consent aliases and display names. */
import type { ApplicationIdentity } from './application-identity.ts'

const blockedIds = [
  'ai.hua.desktop', 'ai.hua.cua', 'ai.hua.computer-use', 'com.deepseek.harness.computer-use', 'com.github.electron',
  'com.apple.systempreferences', 'com.apple.systemsettings', 'com.apple.preference',
  'com.apple.securityagent', 'com.apple.authorizationhost', 'com.apple.security.authorizationhost', 'com.apple.coreauthui',
  'com.apple.usernotificationcenter', 'com.apple.tccd', 'com.apple.securityuiagent',
  'com.apple.keychainaccess', 'com.apple.passwords', 'com.apple.terminal', 'com.apple.scripteditor2',
  'com.apple.automator', 'com.apple.shortcuts', 'com.apple.scripteditor', 'com.microsoft.vscode',
  'com.microsoft.vscodeinsiders', 'com.googlecode.iterm2', 'dev.warp.warp-stable',
  'com.mitchellh.ghostty', 'org.alacritty', 'org.wezfurlong.wezterm', 'net.kovidgoyal.kitty',
  'com.agilebits.onepassword', 'com.agilebits.onepassword7', 'com.1password.1password',
  'com.bitwarden.desktop', 'org.keepassxc.keepassxc', 'com.lastpass.lastpass', 'com.dashlane.dashlane',
  'windows.immersivecontrolpanel', 'microsoft.windows.immersivecontrolpanel', 'microsoft.windows.settings',
  'microsoft.windows.creddialoghost', 'microsoft.windows.securityhealthui', 'microsoft.sechealthui',
  'microsoft.windowsterminal', 'microsoft.windowsterminalpreview', 'microsoft.windows.powershell',
  'microsoft.powershell', 'microsoft.windows.commandprompt', 'microsoft.visualstudiocode', 'microsoft.windows.script.host',
  'agilebits.1password', '8bit.bitwarden', 'bitwarden.bitwarden', 'keepassxc',
]

const blockedExecutables = new Set([
  'hua', 'hua helper', 'hua-cua-native', 'hua-cua-windows', 'dsh-cua-native', 'dsh-cua-windows', 'electron',
  'authorizationhost', 'systemsettings', 'system settings', 'system preferences', 'control', 'consent', 'credentialuibroker',
  'creddialoghost', 'logonui', 'useraccountcontrolsettings', 'securityhealthsystray', 'sechealthui',
  'securityagent', 'coreauthui', 'keychain access', 'passwords', '1password', 'keepass', 'keepassxc',
  'bitwarden', 'lastpass', 'dashlane', 'vaultcmd', 'cmd', 'conhost', 'openconsole', 'windowsterminal',
  'wt', 'powershell', 'pwsh', 'powershell_ise', 'wscript', 'cscript', 'wsl', 'bash', 'mintty', 'git-bash',
  'code', 'code - insiders', 'cursor', 'terminal', 'iterm2', 'warp', 'wezterm-gui',
  'alacritty', 'kitty', 'ghostty', 'script editor', 'automator',
])

const sessionIds = [
  'com.apple.safari', 'com.apple.safaritechnologypreview', 'com.google.chrome', 'org.mozilla.firefox',
  'com.microsoft.edgemac', 'com.brave.browser', 'com.operasoftware.opera', 'company.thebrowser.browser',
  'com.vivaldi.vivaldi', 'org.chromium.chromium', 'org.whispersystems.signal-desktop',
  'com.apple.ichat', 'com.apple.mobilesms', 'com.tencent.xinwechat',
  'com.tencent.qq', 'com.tencent.weworkmac', 'com.bytedance.feishu', 'com.larksuite.lark',
  'com.alibaba.dingtalkmac', 'com.tinyspeck.slackmacgap', 'com.microsoft.teams', 'com.microsoft.teams2',
  'ru.keepcoder.telegram', 'org.telegram.desktop', 'com.hnc.discord', 'net.whatsapp.whatsapp',
  'chrome', 'google.chrome', 'microsoft.microsoftedge', 'msedge', 'firefox', 'mozilla.firefox',
  'msteams', 'microsoftteams', 'microsoft.skypeapp', 'microsoft.teams', 'tencent.wechat', 'tencent.weixin', 'tencent.qq',
  '5319275a.whatsappdesktop', 'tencentwechatlimited.wechat', 'tencenttechnologyshenzhen.wechat',
  'slacktechnologies.slack', 'telegrammessengerllp.telegramdesktop',
]

const sessionExecutables = new Set([
  'chrome', 'chromium', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'arc', 'safari', 'browser',
  '360se', '360chrome', 'qqbrowser', 'wechat', 'weixin', 'qq', 'tim', 'wxwork', 'dingtalk', 'feishu',
  'lark', 'teams', 'ms-teams', 'slack', 'discord', 'telegram', 'whatsapp', 'signal', 'skype', 'messages',
])

function matches(id: string, prefixes: readonly string[]): boolean {
  return prefixes.some(prefix => id === prefix || id.startsWith(prefix + '.') || id.startsWith(prefix + '_') || id.startsWith(prefix + '!'))
}

/**
 * @param app Fresh native selection before matching any stored permission.
 * @returns The maximum permission scope across every reported path and application ID.
 */
export function applicationPolicy(app: ApplicationIdentity & { bundleId?: string | undefined; executablePath?: string | undefined }) {
  const ids = [...app.attributes?.['windows.aumid'] ?? [], app.bundleId ?? ''].map(id => id.toLowerCase())
  const paths = [...app.attributes?.['windows.executablePath'] ?? [], app.executablePath ?? '']
  const names = paths.map(path => path.replace(/^.*[\\/]/u, '').toLowerCase().replace(/\.exe$/u, ''))
  if (ids.some(id => matches(id, blockedIds)) || names.some(name => blockedExecutables.has(name))) return 'blocked'
  if (ids.some(id => matches(id, sessionIds)) || names.some(name => sessionExecutables.has(name))) return 'session'
  return 'persistent'
}
