/** 批量注册模型，部分失败时释放已注册的模型。 */

import type { ModelRegistry, ModelSpec } from '@hua/generation'

/**
 * @param registry - GEN 模型注册表。
 * @param specs - 同一插件拥有的模型。
 * @returns 按注册顺序的逆序注销模型的函数。
 */
export function registerModels(registry: ModelRegistry, specs: readonly ModelSpec[]): () => void {
  const disposers: Array<() => void> = []
  try {
    for (const spec of specs) {
      disposers.push(registry.register(spec))
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
