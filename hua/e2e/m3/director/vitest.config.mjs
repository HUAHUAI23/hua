import paths from 'vite-tsconfig-paths'
import { standardDecoratorPlugin, vitestExecArgv } from '../../../../vitest.shared.ts'

export default {
  plugins: [paths({ projects: ['./tsconfig.base.json'] }), standardDecoratorPlugin()],
  test: { include: ['hua/e2e/m3/director/*.spec.mts'], execArgv: vitestExecArgv, testTimeout: 120_000 },
}
