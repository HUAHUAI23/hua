// Shared workspace contract for video creation and editing. Keep the persisted 'production' namespace.
export { JOB_KINDS, type ChainOutcome, type ProductionEditingPort, type ProductionPorts, type ProductionWorkspace } from './video-studio/ports'
export { attributeRequest, callerContextOf, chainFailure, chainRunOf, chainExecution, defineTool, existingWorkspaceOf, label, PACK, text, workspaceOf, writeFields } from './video-studio/tools/shared'
