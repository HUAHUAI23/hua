/** 同一数据库的第二个进程内连接，在收到信号后与测试线程同时登记。 */
import { parentPort, workerData } from 'node:worker_threads'
import { register } from 'tsx/esm/api'

register({ tsconfig: 'tsconfig.base.json' })
const { Config, HuaDatabase } = await import('@hua/db')
const { ChainStore } = await import('../src/store.ts')
const { path, input, sessionId } = workerData
const database = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
const store = new ChainStore(database)
parentPort.once('message', () => {
  try {
    parentPort.postMessage(store.reserve(input, sessionId, 'CNY'))
  } finally {
    database.close()
  }
})
parentPort.postMessage('ready')
