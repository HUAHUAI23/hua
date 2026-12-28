/** 停服后由服务器所有者在本机终端重置密码。 */
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { passwordHint, savePassword, validPassword } from './password.ts'

/**
 * @param home - 浏览器版实例数据目录。
 * @param args - 禁止通过命令行传密码。
 * @returns 终端操作的退出状态。
 */
export async function resetPassword(home: string, args: readonly string[]): Promise<number> {
  if (args.length || !process.stdin.isTTY || !process.stderr.isTTY) {
    console.error('请在服务器终端运行 dsh --profile hua-web --reset-password，不要附加密码')
    return 1
  }
  const terminal = createInterface({
    input: process.stdin,
    output: new Writable({ write(_chunk, _encoding, done) { done() } }),
    terminal: true,
    historySize: 0,
  })
  const abort = new AbortController()
  terminal.on('SIGINT', () => abort.abort())
  try {
    process.stderr.write(`请确认服务已停止。\n${passwordHint}（输入隐藏）\n新密码 > `)
    const password = await terminal.question('', { signal: abort.signal })
    if (!validPassword(password)) {
      console.error(`\n${passwordHint}`)
      return 1
    }
    process.stderr.write('\n确认新密码 > ')
    if (password !== await terminal.question('', { signal: abort.signal })) {
      console.error('\n两次密码不一致')
      return 1
    }
    await savePassword(home, password, 'reset')
    console.error('\n密码已重设，请重新启动浏览器版')
    return 0
  } catch {
    console.error('\n未完成重设，请检查数据目录和写入权限后重试')
    return 1
  } finally {
    terminal.close()
  }
}
