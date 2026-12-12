/**
 * What Seedance's asset references cover, wherever the asset library lives (Volcengine's own, or a
 * relay's in front of it): Seedance 2.x takes `asset://` in place of an image; earlier Seedance and
 * Seedream do not. The images a person's face can be in are the ones registered.
 */
import type { ResourceKind, ResourceRole } from '@mina/contracts/modules/tasks'
import { VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL, VOLCENGINE_SEEDANCE_2_5_MODEL } from '@mina/contracts/modules/tasks/video-model-params'

const ASSET_MODELS = new Set(['doubao-seedance-2-0-260128', 'doubao-seedance-2-0-fast-260128', VOLCENGINE_SEEDANCE_2_5_MODEL, VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL])
const REVIEWED_ROLES = new Set<ResourceRole>(['first_frame', 'last_frame', 'reference_image'])

export const seedanceTakesAssets = (model: string): boolean => ASSET_MODELS.has(model)

export const seedanceReviews = (model: string, input: { kind: ResourceKind; role: ResourceRole }): boolean =>
  seedanceTakesAssets(model) && input.kind === 'image' && REVIEWED_ROLES.has(input.role)
