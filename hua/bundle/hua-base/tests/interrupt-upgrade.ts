/** 仅供升级测试的子进程。中断时 SQLite 的写事务仍在进行中。 */
import { Config, HuaDatabase, resolveConfig, upgradeDatabase, type SqliteSession } from '@hua/db'
import { MEDIA_REFERENCE_TABLE } from '@hua/media-store/migrations'
import { HUA_MIGRATIONS } from '../src/migrations.ts'

const database = HuaDatabase.open(resolveConfig(Config({})))
database.registerBackupTable(MEDIA_REFERENCE_TABLE)
const modules = HUA_MIGRATIONS.map(entry => entry.module !== 'knowledge' ? entry : {
  ...entry,
  migrations: entry.migrations.map(migration => migration.version !== 2 ? migration : {
    version: migration.version,
    up(db: SqliteSession) {
      migration.up(db)
      process.exit(86)
    },
  }),
})
upgradeDatabase(database, modules, '1.0.0')
