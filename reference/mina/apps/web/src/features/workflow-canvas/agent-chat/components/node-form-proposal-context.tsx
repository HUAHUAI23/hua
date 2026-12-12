/** 在聊天消息提案卡与当前节点表单之间传递应用、撤销和重生成能力。 */
import { createContext, useContext, type ReactNode } from 'react'
import type { NodeFormChange, NodeFormSnapshot } from '@mina/contracts/modules/canvas/node-form-revise'

export interface NodeFormProposalController {
  applyChanges(changes: readonly NodeFormChange[]): boolean
  regenerate(): void
  regenerating: boolean
  /** Run the node with what it holds now; present when the surface can run it. */
  run?: (() => void) | undefined
  snapshot: NodeFormSnapshot
}

const NodeFormProposalContext = createContext<NodeFormProposalController | undefined>(undefined)

export const NodeFormProposalProvider = ({
  children,
  value,
}: { children: ReactNode; value: NodeFormProposalController }) => (
  <NodeFormProposalContext.Provider value={value}>{children}</NodeFormProposalContext.Provider>
)

export const useNodeFormProposalController = (): NodeFormProposalController | undefined =>
  useContext(NodeFormProposalContext)
