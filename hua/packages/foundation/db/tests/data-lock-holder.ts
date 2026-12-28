/** 独占数据目录并保持运行的子进程，由测试结束。 */
import { claimDataDirectory, HuaDataInUseError, type DataProgram } from '../src/index.ts'

const [path = '', program = ''] = process.argv.slice(2)
try {
  await claimDataDirectory(path, program as DataProgram)
  process.stdout.write('held')
  setInterval(() => undefined, 60_000)
} catch (error) {
  if (!(error instanceof HuaDataInUseError)) throw error
  process.stdout.write(`refused:${String(error.holder?.pid)}`)
}
