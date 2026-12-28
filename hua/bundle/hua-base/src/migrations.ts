/** 桌面 Host 在解析 profile 之前升级本机数据库。 */
import * as databaseApi from '@hua/db'
import { claimDataDirectory, Config, HuaDatabase, migrateAll, needsUpgrade, resolveConfig, upgradeDatabase, type DataProgram, type ModuleMigrations, type UpgradeReport } from '@hua/db'
import { MEDIA_MIGRATIONS, MEDIA_REFERENCE_TABLE } from '@hua/media-store/migrations'
import { ATTACHMENT_IMAGE_MIGRATIONS } from '@hua/attachments-media/migrations'
import { STORY_ASSET_MIGRATIONS } from '@hua/story-assets/migrations'
import { ENTITLEMENT_MIGRATIONS } from '@hua/entitlement/migrations'
import { CANVAS_MIGRATIONS } from '@hua/canvas-yjs/migrations'
import { PROMPT_PRESET_MIGRATIONS } from '@hua/prompt-presets/migrations'
import { PROMPT_PACK_MIGRATIONS } from '@hua/prompt-packs/migrations'
import { DOCUMENT_MIGRATIONS } from '@hua/documents/migrations'
import { REFERENCE_VIDEO_MIGRATIONS } from '@hua/reference-video-local/migrations'
import { migrations as KNOWLEDGE_MIGRATIONS } from '@hua/knowledge/migrations'
import { CONNECTION_MIGRATIONS } from '@hua/connections/migrations'
import { GEN_TASK_MIGRATIONS, LOCAL_TASK_MIGRATIONS } from '@hua/gen-tasks/migrations'
import { USAGE_MIGRATIONS } from '@hua/usage/migrations'
import { FLOW_MIGRATIONS } from '@hua/flows/migrations'
import { COMPOSE_MIGRATIONS } from '@hua/compose/migrations'
import { STYLE_PROFILE_MIGRATIONS } from '@hua/style-profiles/migrations'
import { CHAIN_MIGRATIONS } from '@hua/chains/migrations'
import { PLAYBOOK_MIGRATIONS } from '@hua/playbooks/migrations'
import { ASSET_IMAGE_REQUEST_MIGRATIONS } from '@hua/tool-assets/migrations'

export { HuaDataInUseError, HuaDbError } from '@hua/db'

/** 媒体先于附件，文档先于剧本，任务表先于成片合成。包含首次会话才会加载的工具。 */
export const HUA_MIGRATIONS: readonly ModuleMigrations[] = [
  { module: 'media', migrations: MEDIA_MIGRATIONS },
  { module: 'attachment_images', migrations: ATTACHMENT_IMAGE_MIGRATIONS },
  { module: 'story_assets', migrations: STORY_ASSET_MIGRATIONS },
  { module: 'entitlement', migrations: ENTITLEMENT_MIGRATIONS },
  { module: 'canvas', migrations: CANVAS_MIGRATIONS },
  { module: 'prompt_presets', migrations: PROMPT_PRESET_MIGRATIONS },
  { module: 'prompt_packs', migrations: PROMPT_PACK_MIGRATIONS },
  { module: 'documents', migrations: DOCUMENT_MIGRATIONS },
  { module: 'reference_video', migrations: REFERENCE_VIDEO_MIGRATIONS },
  { module: 'knowledge', migrations: KNOWLEDGE_MIGRATIONS },
  { module: 'connections', migrations: CONNECTION_MIGRATIONS },
  { module: 'gen_tasks', migrations: GEN_TASK_MIGRATIONS },
  { module: 'local_tasks', migrations: LOCAL_TASK_MIGRATIONS },
  { module: 'usage', migrations: USAGE_MIGRATIONS },
  { module: 'flows', migrations: FLOW_MIGRATIONS },
  { module: 'compose', migrations: COMPOSE_MIGRATIONS },
  { module: 'style_profiles', migrations: STYLE_PROFILE_MIGRATIONS },
  { module: 'chains', migrations: CHAIN_MIGRATIONS },
  { module: 'playbooks', migrations: PLAYBOOK_MIGRATIONS },
  { module: 'asset_image_requests', migrations: ASSET_IMAGE_REQUEST_MIGRATIONS },
]

/**
 * 独占本机数据目录，在恢复、升级数据库和启动插件之前调用。持有到进程退出，进程崩溃时由系统释放。
 * @param program - 当前程序，供被拒绝的一方显示。
 * @param waitMs - 占用者不是命令行时最多等待的毫秒数。
 * @param signal - 提供时可中断等锁，省略时只按等待时限退出。
 * @returns 释放函数，仅在不再启动 Host 时使用。
 * @throws HuaDataInUseError 仍被其他进程占用，此时没有读写数据库。
 */
export function claimHuaData(program: DataProgram, waitMs = 0, signal?: AbortSignal): Promise<() => void> {
  return claimDataDirectory(resolveConfig(Config({})).path, program, waitMs, signal)
}

/**
 * 失败时关闭连接并向 Host 抛出原始错误。插件随后自行打开同一数据库。
 * @param appVersion - 桌面构建版本，写入更新前备份的文件名。
 * @param backupFile - 用户确认的备份，仅在上一个 Host 停止后传入。
 * @returns 本次提交的迁移和备份位置。
 */
export function upgradeHuaDatabase(appVersion: string, backupFile?: string): UpgradeReport {
  const config = resolveConfig(Config({}))
  if (backupFile !== undefined) {
    // Older database packages cannot safely restore queued tasks. Never copy a backup directly.
    const api: typeof databaseApi & { restoreDatabase?: (settings: typeof config, file: string) => string } = databaseApi
    if (!api.restoreDatabase) throw new Error('Hua database restore unavailable')
    api.restoreDatabase(config, backupFile)
  }
  const database = HuaDatabase.open(config)
  try {
    database.registerBackupTable(MEDIA_REFERENCE_TABLE)
    return upgradeDatabase(database, HUA_MIGRATIONS, appVersion)
  } finally {
    database.close()
  }
}

/**
 * 命令行启动插件前检查数据库。全新数据库直接建表，已有数据需要升级时不改动，由桌面版备份后升级。
 * @returns 数据库结构是否与当前版本一致。
 * @throws HuaDbError 数据库由更新的版本写入、损坏或无法打开。
 */
export function huaDatabaseReady(): boolean {
  const database = HuaDatabase.open(resolveConfig(Config({})))
  try {
    if (needsUpgrade(database, HUA_MIGRATIONS)) return false
    migrateAll(database, HUA_MIGRATIONS)
    return true
  } finally {
    database.close()
  }
}

/**
 * 仅在主窗口与 Host 持续就绪后登记版本，失败启动保留更新前备份。
 * @param appVersion - 当前运行的桌面版本。
 */
export function confirmHuaStartup(appVersion: string): void {
  const database = HuaDatabase.open(resolveConfig(Config({})))
  try {
    database.confirmAppVersion(appVersion, { count: 2, maxAgeMs: 30 * 86_400_000 })
  } finally {
    database.close()
  }
}
