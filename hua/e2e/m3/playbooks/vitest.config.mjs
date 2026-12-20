/** 复用仓库源码解析和装饰器，仅运行路线 B。 */
import base from '../../../../vitest.config.ts'

export default {
  plugins: base.plugins,
  resolve: base.resolve,
  test: { include: ['hua/e2e/m3/playbooks/*.spec.mts'], testTimeout: 120_000, fileParallelism: false },
}
