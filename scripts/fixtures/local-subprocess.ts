import type { Context } from '@deepseek-ai/cordis'
import SubprocessProvider from '@deepseek-ai/dsh-subprocess-local'

/** Use POSIX process groups for disposable CLI fixtures. Per-command systemd
 * scopes launch a TypeScript runner for every Git or SSH command on Linux. */
export default class LocalSubprocessRuntime extends SubprocessProvider {
  constructor(ctx: Context) {
    super(ctx)
    if (process.platform === 'linux') this.internals.platform = 'darwin'
  }
}
