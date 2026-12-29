/** `dsh hua-run` 的参数。启动器在打开数据前解析一次，启动插件再用同一定义读取。 */
import { Command, Option } from 'commander'
import { APPROVAL_POLICIES, type ApprovalPolicy } from '@deepseek-ai/dsh-user-approval'

/** 一次任务的参数。 */
export interface HuaRunOptions {
  /** 任务文字，缺省时从标准输入读取。 */
  readonly task?: string
  /** 工作区目录，缺省时为当前目录。 */
  readonly workspace?: string
  /** 本次运行内的生成不逐次确认。 */
  readonly allowSpend: boolean
  /** 标准输出改为逐行 JSON。 */
  readonly json: boolean
  /** 使用本工作区的上一次命令行会话。 */
  readonly continue?: true
  /** 恢复生成，不发送消息。 */
  readonly resume?: true
  readonly sessionId?: string
  readonly export?: string
  readonly permissionMode?: string
  readonly approvalPolicy?: ApprovalPolicy
}

const VALUE_OPTIONS = new Set(['--workspace', '--session-id', '--export', '--permission-mode', '--approval-policy'])

/**
 * 判断调用方是否要求 JSON，供参数本身有误时选择错误格式。
 * @param args - profile 名之后的原始参数。
 * @returns `--json` 是否作为选项出现，不含选项的值和 `--` 之后的文字。
 */
export function wantsJson(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === undefined || argument === '--') return false
    if (argument === '--json') return true
    if (VALUE_OPTIONS.has(argument)) index += 1
  }
  return false
}

/**
 * 创建命令定义。参数通过校验后才调用 `accept`。
 * @param accept - 接收解析后的参数。
 * @param stdinIsTty - 标准输入是否为终端。终端下没有任务文字时报用法错误。
 * @returns 新的命令对象。
 */
export function huaRunCommand(accept: (options: HuaRunOptions) => void, stdinIsTty: boolean): Command {
  const program = new Command()
  program
    .name('dsh hua-run')
    .description('让 hua 助手完成一项任务后退出。答复、画布和文件路径写到标准输出，过程和提示写到标准错误。')
    .helpOption('-h, --help', '显示这份说明')
    .option('--workspace <目录>', '工作区目录，默认为当前目录')
    .option('--continue', '接着本工作区上次命令行会话发送消息')
    .option('--session-id <ID>', '指定要继续的会话，可配合 --resume 恢复生成')
    .option('--resume', '只等待上次会话的生成结果，不向助手发送消息')
    .option('--export <目录>', '把生成结果复制到目录，不覆盖已有文件')
    .option('--allow-spend', '允许本次任务直接生成图片、视频和音频，不逐次确认')
    .option('--json', '标准输出改为逐行 JSON，最后一行含会话、画布、文件路径和结果')
    .option('--permission-mode <预设>', '本次任务使用的权限预设')
    .addOption(new Option('--approval-policy <方式>', '文件、命令等权限请求的处理方式').choices([...APPROVAL_POLICIES]))
    .argument('[任务...]', '任务文字，多个词用空格连接，- 表示从标准输入读取')
    .addHelpText('after', `
示例：
  dsh hua-run "把 剧本.md 按集拆成画布"
  dsh hua-run --workspace ~/作品/雾港 --allow-spend "为第 1 集的每个角色生成一张定妆照"
  dsh hua-run --json "列出这个工作区的画布" > result.jsonl
  dsh hua-run --resume --export ./成片
  dsh hua-run --continue "把刚才那张图加到画布上"
  dsh hua-run - < 任务.txt

退出码：0 完成，1 失败，2 需要确认生成但无法确认，3 hua 的数据正被占用。`)
    .action(() => {
      const { args } = program
      if (args.length > 1 && args.includes('-')) program.error('error: - 只能单独作为任务')
      const joined = args.join(' ')
      const task = args.length === 0 || joined === '-' ? undefined : joined
      const options = program.opts<Partial<HuaRunOptions>>()
      if (options.export?.trim() === '') program.error('error: --export 需要目录')
      if (options.sessionId?.trim() === '') program.error('error: --session-id 需要会话 ID')
      if (options.continue && (options.sessionId || options.resume)) program.error('error: --continue 不能与 --session-id 或 --resume 同用')
      if (options.resume && (args.length || options.allowSpend || options.approvalPolicy || options.permissionMode)) {
        program.error('error: --resume 只恢复生成，不接受新任务或授权参数')
      }
      if (task?.trim() === '' || (!options.resume && args.length === 0 && stdinIsTty)) {
        program.error('error: 缺少任务，例如：dsh hua-run "把 剧本.md 按集拆成画布"')
      }
      const { workspace, permissionMode, allowSpend, json } = options
      if (workspace?.trim() === '') program.error('error: --workspace 需要目录')
      if (permissionMode?.trim() === '') program.error('error: --permission-mode 需要预设名称')
      accept({
        ...options,
        ...task === undefined ? {} : { task },
        allowSpend: allowSpend === true,
        json: json === true,
        ...permissionMode === undefined ? {} : { permissionMode: permissionMode.trim() },
      })
    })
  return program
}
