/**
 * Vitest entrypoint for the offline DIR-0 director replay corpus.
 *
 * Follows the `hua/evals/README.md` pattern so Vitest discovers the suite under
 * the existing presets test tree without modifying root `vitest.config.ts`
 * or importing the `hua-director` preset.
 */
import { registerDirectorReplaySuite } from '../../../../evals/director/replay.ts'

registerDirectorReplaySuite()
