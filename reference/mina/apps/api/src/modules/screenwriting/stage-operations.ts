import type { ScriptStageOperationGuard,ScriptStageRun } from '@mina/contracts/modules/screenwriting'
import type { ScriptCheckpointCommitter } from './checkpoint-committer'
import type { ScreenwritingRepository } from './screenwriting.repository'
import type { ScreenwritingRuntimeRepository } from './runtime.repository'
import type { ScriptPlaybookProvider } from './services/script-stages.service'
import type { ScriptReopenSources } from './reopen-preview'

export interface ScriptStageOperationScope {
  repository: ScreenwritingRepository
  runtime: ScreenwritingRuntimeRepository
  committer: ScriptCheckpointCommitter
  playbooks: ScriptPlaybookProvider
  reopenSources(): Promise<ScriptReopenSources>
}
export interface ScriptStageOperations {
  inspect<T>(input: { accountId: string; scriptId: string; stage: number }, work: (scope: ScriptStageOperationScope) => Promise<T>): Promise<T>
  /** Only deterministic control operations belong inside this transaction. */
  execute(input: ScriptStageOperationGuard & { accountId: string; userId?: string; scriptId: string; stage: number;
    operation: 'confirm' | 'revise' | 'rollback' | 'reopen' | 'auto_confirm'; payload: unknown },
    work: (scope: ScriptStageOperationScope) => Promise<ScriptStageRun>): Promise<ScriptStageRun>
}
