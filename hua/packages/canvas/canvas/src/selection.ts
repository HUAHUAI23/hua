/** Host 会话画布选择接口。共享画布类型不能加载 Host 的 SessionStore 声明。 */
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { CanvasId } from '@hua/ids'
import type { CanvasMeta, CanvasService } from './index.ts'

/** 会话的操作目标独立于 CanvasMeta.sessionId，仅 Host 能变更。 */
export interface CanvasSelection {
  /** 显式选择优先于主画布。已删除的选择视为空，不创建画布或切换目标。 */
  current(canvas: Pick<CanvasService, 'canvasForSession'> & Partial<Pick<CanvasService, 'get' | 'projectForSession'>>, session: Session): CanvasId | undefined
  /** 仅在会话还没有选择记录时，写入主画布供普通分支继承。 */
  recordMain(canvas: Pick<CanvasService, 'canvasForSession'>, session: Session): void
  /** 首次使用自动创建。相同调用在估价、审批和执行时使用同一目标。 */
  target(canvas: CanvasService, session: Session, call?: object): CanvasId
  /** 验证目标存在后将选择追加到会话记录。 */
  select(canvas: CanvasService, session: Session, id: CanvasId, source: 'create' | 'open'): CanvasMeta
  /** 仅对当前工具执行栈暴露由 Host 确定的目标。 */
  active(sessionId: SessionId): CanvasId | undefined
  /** 通过调用对象隔离并发工具的操作目标。 */
  run<T>(call: object, execute: () => T): T
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    canvasSelection: CanvasSelection
  }
}
