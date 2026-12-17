/** 文档版本提交后的更新通知。 */
import type { Logger } from '@deepseek-ai/cordis'
import type { DocumentVersion } from './contract.ts'

/**
 * @param version - 已提交的版本。
 * @param emit - 接收版本副本的监听器。
 * @param logger - 记录通知错误的 Host 日志，独立内存服务可省略。
 */
export function notify(version: DocumentVersion, emit?: (value: DocumentVersion) => void, logger?: Logger): void {
  try {
    emit?.(structuredClone(version))
  } catch (error) {
    logger?.warn('Document update listener failed after commit', { documentId: version.documentId, version: version.version, error })
  }
}
