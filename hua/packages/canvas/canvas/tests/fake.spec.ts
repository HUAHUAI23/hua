import { createFakePlanCanvas } from '@hua/canvas'
import { newCanvasId } from '@hua/ids'
import { describe } from 'vitest'
import { insertPlanContract } from './insert-plan-contract.ts'

describe('CanvasService.insertPlan (fake)', () => {
  insertPlanContract(projectId => {
    const id = newCanvasId()
    const canvas = createFakePlanCanvas({ id, ...(projectId && { projectId }) })
    return {
      canvas, id, origins: canvas.origins,
      editNode(nodeId, edit) { canvas.editNode(nodeId, edit) },
    }
  })
})
