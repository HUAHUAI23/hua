/**
 * Hua 跨模块共享的 zod schema 与类型（F7a）。外部输入（IPC、Remote、工具参数、SQLite 中的 JSON）在边界上用这里的
 * schema 解析；同进程内的类型化调用直接使用推导出的类型。
 *
 * @module @hua/contracts
 */

export * from './annotations.ts'
export * from './canvas.ts'
export * from './cloud.ts'
export * from './ids.ts'
export * from './insert-plan.ts'
export * from './plan-graph.ts'
export * from './plan-item.ts'
export * from './reference.ts'
export * from './story-assets.ts'
export * from './tasks.ts'
export * from './video-duration.ts'
