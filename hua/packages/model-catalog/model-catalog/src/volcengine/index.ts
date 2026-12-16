/** Volcengine Ark built-in Seedream and Seedance ModelSpecs and registration helper. */

import type { ModelRegistry, ModelSpec } from '@hua/generation'
import { VOLCENGINE_SEEDANCE_SPECS } from './seedance.ts'
import { VOLCENGINE_SEEDREAM_SPECS } from './seedream.ts'

export {
  VOLCENGINE_ARK_FORMAT,
  VOLCENGINE_PROVIDER,
  VOLCENGINE_REFERENCE_CURRENCY,
  VolcengineMediaInputSchema,
  volcengineModelKey,
} from './shared.ts'

export {
  VOLCENGINE_SEEDREAM_5_5_FRAME,
  VOLCENGINE_SEEDREAM_5_5_LAYER_FRAME,
  VOLCENGINE_SEEDREAM_5_5_MODEL,
  VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES,
  VOLCENGINE_SEEDREAM_5_5_RATIOS,
  VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS,
  VOLCENGINE_SEEDREAM_5_5_SIZE_MATRIX,
  VOLCENGINE_SEEDREAM_5_5_SIZE_OPTIONS,
  VOLCENGINE_SEEDREAM_5_PRO_FRAME,
  VOLCENGINE_SEEDREAM_5_PRO_LAYER_FRAME,
  VOLCENGINE_SEEDREAM_5_PRO_MODEL,
  VOLCENGINE_SEEDREAM_5_PRO_PIXEL_SIZES,
  VOLCENGINE_SEEDREAM_5_PRO_RATIOS,
  VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS,
  VOLCENGINE_SEEDREAM_5_PRO_SIZE_MATRIX,
  VOLCENGINE_SEEDREAM_5_PRO_SIZE_OPTIONS,
  VOLCENGINE_SEEDREAM_SPECS,
  VolcengineSeedream55ParamsSchema,
  VolcengineSeedreamProParamsSchema,
  volcengineSeedream55Spec,
  volcengineSeedreamProSpec,
  type VolcengineSeedream55Params,
  type VolcengineSeedreamConfig,
  type VolcengineSeedreamProParams,
} from './seedream.ts'

export {
  VOLCENGINE_SEEDANCE_1_5_PRO_MODEL,
  VOLCENGINE_SEEDANCE_2_0_FAST_MODEL,
  VOLCENGINE_SEEDANCE_2_0_MINI_DURATIONS,
  VOLCENGINE_SEEDANCE_2_0_MINI_MODEL,
  VOLCENGINE_SEEDANCE_2_0_MODEL,
  VOLCENGINE_SEEDANCE_2_5_DURATIONS,
  VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL,
  VOLCENGINE_SEEDANCE_2_5_MODEL,
  VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS,
  VOLCENGINE_SEEDANCE_2_5_TASK_TYPES,
  VOLCENGINE_SEEDANCE_SPECS,
  VOLCENGINE_VIDEO_FRAME,
  VOLCENGINE_VIDEO_RATIOS,
  VOLCENGINE_VIDEO_RESOLUTIONS,
  VOLCENGINE_VIDEO_SERVICE_TIERS,
  VolcengineSeedance20MiniParamsSchema,
  VolcengineSeedance25FlashParamsSchema,
  VolcengineSeedance25ParamsSchema,
  VolcengineSeedanceParamsSchema,
  createVolcengineSeedanceSpec,
  volcengineSeedance15ProSpec,
  volcengineSeedance20FastSpec,
  volcengineSeedance20MiniSpec,
  volcengineSeedance20Spec,
  volcengineSeedance25FlashSpec,
  volcengineSeedance25Spec,
  type VolcengineSeedance20MiniParams,
  type VolcengineSeedance25FlashParams,
  type VolcengineSeedance25Params,
  type VolcengineSeedanceConfig,
  type VolcengineSeedanceMedia,
  type VolcengineSeedanceParams,
} from './seedance.ts'

/** All built-in Volcengine Ark Seedream and Seedance ModelSpecs. */
export const VOLCENGINE_ARK_MODEL_SPECS: readonly ModelSpec[] = [
  ...VOLCENGINE_SEEDREAM_SPECS,
  ...VOLCENGINE_SEEDANCE_SPECS,
]

/**
 * Register every built-in Volcengine Ark ModelSpec on a Generation ModelRegistry.
 * Rolls back already-registered specs if any registration fails.
 * @param registry - Target ModelRegistry owned by {@link @hua/generation}.
 * @returns Disposer that removes the registered Volcengine Ark specs.
 */
export function registerVolcengineArkModels(registry: ModelRegistry): () => void {
  const disposers: Array<() => void> = []
  try {
    for (const spec of VOLCENGINE_ARK_MODEL_SPECS) {
      disposers.push(registry.register(spec))
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
