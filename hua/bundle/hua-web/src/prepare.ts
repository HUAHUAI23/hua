/** 浏览器版在解析 profile、监听端口和启动插件前检查开发期数据版本。 */
import { checkDataVersion, claimDataDirectory, Config, HuaDbError, resolveConfig } from '@hua/db'

/**
 * 成功时与随后启动的数据库插件共用目录锁，持有至进程退出。
 * @returns 拒绝启动时给终端的说明，成功时返回 undefined。
 */
export async function prepareHuaWeb(): Promise<string | undefined> {
  const { path } = resolveConfig(Config({}))
  let release: (() => void) | undefined
  try {
    release = await claimDataDirectory(path, 'web')
    checkDataVersion(path)
    return undefined
  } catch (error) {
    release?.()
    if (!(error instanceof HuaDbError)) throw error
    if (error.code === 'HUA_DB_IN_USE') return '其他程序正在使用这份数据，请退出后重试。'
    return error.message
  }
}
