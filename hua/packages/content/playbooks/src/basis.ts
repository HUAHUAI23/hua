/** 写作预览与采用共用的直接依据比较。 */
import type { BasisRef } from '@hua/documents/types'

/** @param ref - 保存的依据。
 * @returns 区分同名资料和不同版本的键。
 */
export function basisKey(ref: BasisRef): string {
  return `${ref.documentId}:${ref.version}`
}

/**
 * @param inputs - 实际读取的文档版本。
 * @param expected - 估价或采纳时锁定的版本。
 * @returns 两组文档版本是否一致。
 */
export function sameBasis(inputs: readonly BasisRef[], expected: readonly BasisRef[]): boolean {
  const keys = new Set(inputs.map(basisKey))
  return inputs.length === expected.length && expected.every(ref => keys.delete(basisKey(ref)))
}
