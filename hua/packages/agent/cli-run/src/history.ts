/** 只保存命令行接续所需的工作区与会话标识。任务状态始终由 genTasks 提供。 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { SessionId } from '@deepseek-ai/dsh-session'

/**
 * @returns 启动器设置的本机数据目录。
 */
export function runHome(): string {
  const home = process.env.HUA_HOME
  if (!home) throw new HarnessError('缺少命令行数据目录。', 'HUA_RUN_NO_HOME')
  return home
}

function historyPath(home: string, workspace: string, id?: string): string {
  const key = createHash('sha256').update(JSON.stringify([workspace, id])).digest('hex')
  return join(home, 'cli', 'sessions', `${key}.json`)
}

/**
 * 保存当前工作区的会话索引，追加子会话时只更新该会话的记录。
 * @param home - Host 数据目录。
 * @param workspace - 解析过符号链接的工作区。
 * @param sessions - 首项为主会话，其余为已知子会话。
 * @param latest - 新任务开始时设为上一次会话。
 */
export async function remember(home: string, workspace: string, sessions: readonly SessionId[], latest: boolean): Promise<void> {
  const id = sessions[0]
  if (!id) throw new HarnessError('缺少命令行会话记录。', 'HUA_RUN_NO_SESSION')
  const file = historyPath(home, workspace, id)
  const previous = existsSync(file) ? recall(home, workspace, id) : []
  const all = [...new Set([...previous, ...sessions])]
  await writeFileAtomic(file, JSON.stringify({ workspace, sessions: all }), { mode: 0o600 })
  if (latest) await writeFileAtomic(historyPath(home, workspace), JSON.stringify(id), { mode: 0o600 })
}

/**
 * 恢复当前目录下明确指定或最近一次使用的命令行会话。
 * @param home - Host 数据目录。
 * @param workspace - 本次命令的工作区。
 * @param requested - 要恢复的会话，缺省时使用最近一次。
 * @returns 主会话与子会话标识。
 */
export function recall(home: string, workspace: string, requested?: string): readonly SessionId[] {
  try {
    const id: unknown = requested ?? JSON.parse(readFileSync(historyPath(home, workspace), 'utf8'))
    if (typeof id !== 'string' || !id.trim()) throw new Error('无效会话 ID')
    const record: unknown = JSON.parse(readFileSync(historyPath(home, workspace, id), 'utf8'))
    if (!record || typeof record !== 'object' || !('workspace' in record) || record.workspace !== workspace
      || !('sessions' in record) || !Array.isArray(record.sessions) || record.sessions[0] !== id
      || !record.sessions.every(item => typeof item === 'string' && item.trim())) throw new Error('会话与工作区不匹配')
    return record.sessions.map(SessionId)
  } catch (cause) {
    throw new HarnessError('找不到此工作区的命令行会话或记录损坏，请核对 --workspace 和 --session-id。', 'HUA_RUN_NO_SESSION', { cause })
  }
}
