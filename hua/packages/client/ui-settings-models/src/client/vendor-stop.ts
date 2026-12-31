/** 停用或卸载生成厂商插件前的确认。插件页的各个开关共用一份。 */
import type { PluginStopRequest } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { VendorPluginView } from '@hua/connections/types'

/** 等用户确认的一次停用。 */
export interface PendingStop {
  readonly action: PluginStopRequest['action']
  /** 涉及的厂商名称，去重。 */
  readonly names: readonly string[]
  /** 会暂停的任务数。 */
  readonly tasks: number
}

/** 确认状态与操作。 */
export interface VendorStop {
  /**
   * 有任务会暂停时等用户确认。
   * @param request - 将要停止的插件模块。
   * @param name - 界面上已有的本地化名称；省略时用厂商声明的名称。
   * @returns false 时保持启用；读取或计数失败时抛出。
   */
  confirm(request: PluginStopRequest, name?: string): Promise<boolean>
  /** 回答当前等待中的确认。 */
  answer(confirmed: boolean): void
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => PendingStop | undefined
}

/**
 * @param vendors - 读取插件声明过的厂商。
 * @param pausedBy - 停用这些厂商会暂停的任务数。
 * @returns 一份确认状态。
 */
export function createVendorStop(
  vendors: () => Promise<readonly VendorPluginView[]>,
  pausedBy: (vendorIds: readonly string[]) => Promise<number>,
): VendorStop {
  let pending: PendingStop | undefined
  let settle: ((confirmed: boolean) => void) | undefined
  const listeners = new Set<() => void>()
  const publish = (next: PendingStop | undefined): void => {
    pending = next
    for (const listener of listeners) listener()
  }
  const answer = (confirmed: boolean): void => {
    const resolve = settle
    if (!resolve) return
    settle = undefined
    publish(undefined)
    resolve(confirmed)
  }
  return {
    async confirm(request, name) {
      const stopping = (await vendors()).filter(vendor => vendor.active && request.modules.includes(vendor.module))
      if (!stopping.length) return true
      const tasks = await pausedBy([...new Set(stopping.map(vendor => vendor.id))])
      if (!tasks) return true
      answer(false)
      return new Promise<boolean>(resolve => {
        settle = resolve
        publish({ action: request.action, tasks, names: name === undefined ? [...new Set(stopping.map(vendor => vendor.name))] : [name] })
      })
    },
    answer,
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => pending,
  }
}
