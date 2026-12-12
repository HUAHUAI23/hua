/** 统一制片阶段产出索引与右侧文档面板的互斥展示规则。 */
export const shouldShowStageOutputs = (input: {
  documentPanelOpen: boolean
  hasOutputs: boolean
}): boolean => input.hasOutputs && !input.documentPanelOpen
