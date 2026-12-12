/** 定义聊天模块获取可信节点表单上下文所依赖的只读端口。 */
import type { NodeFormSnapshot } from '@mina/contracts/modules/canvas/node-form-revise'

/**
 * 节点表单助手启动前，以可信工作流结果与上游媒体上下文替换浏览器提示。
 */
export interface NodeFormContextResolver {
  resolve(accountId: string, snapshot: NodeFormSnapshot): Promise<{
    mediaSlots: NodeFormSnapshot['mediaSlots']
    outputContext?: NodeFormSnapshot['outputContext']
  }>
}

/**
 * Canvas nodes a canvas conversation message refers to, read from the workflow the server holds.
 * `facts` is everything the model is given about them, complete: it is frozen into the message.
 */
export interface CanvasNodeFactsResolver {
  read(accountId: string, workflowId: string, nodeIds: readonly string[]): Promise<{
    nodes: { id: string; nodeType: string; title: string }[]
    facts: string
  }>
}
