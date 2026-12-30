/** Client-safe subpath used by the generated Canvas Remote contract and the canvas UI. */
export * from './collage.ts'
export { canvasGroupPadding } from './group-layout.ts'
export { CANVAS_CROP_ASPECTS, CANVAS_CROP_POSITIONS } from './index.ts'
export type {
  ApplyResult,
  AgentUndoStatus,
  CanvasChange,
  CanvasCropAspect,
  CanvasAnnotateImageInput,
  CanvasCropImageInput,
  CanvasCropImageResult,
  CanvasCropPosition,
  CanvasCropRect,
  CanvasErrorCode,
  CanvasFilter,
  CanvasGenerationChoice,
  CanvasGenerationDefaults,
  CanvasMeta,
  CanvasDraft,
  CanvasManagement,
  CanvasIncomingEdge,
  CanvasOp,
  CanvasOrigin,
  CanvasSnapshot,
  CanvasService,
  ChangeOptions,
  InsertPlanInput,
  InsertPlanResult,
  PlanCanvasService,
  PlanOrigin,
  ReplaceTextRange,
  UndoScope,
} from './index.ts'
