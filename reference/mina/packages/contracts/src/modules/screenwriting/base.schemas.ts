import { z } from 'zod'

export const ScriptIdSchema = z.string().trim().min(1).max(200)
export const ScriptLocaleSchema = z.enum(['en', 'zh-Hans'])
export const ScriptStageSchema = z.coerce.number().int().min(1).max(1000)
export const SCRIPT_EPISODES_MAX = 10_000
/** Which stage template a stage was created from. Provenance only: the
 * engine never reads it; behaviour follows the stage's own fields. */
export const ScriptStagePresetSchema = z.enum(['episode_outline', 'episode_script'])
export const ScriptSectionIdSchema = z.string().trim().min(1).max(120)
export const ScriptModuleKeySchema = z.string().trim().min(1).max(120)
export const ScriptDocumentTypeSchema = z.string().trim().min(1).max(100).regex(/^[a-z][a-z0-9_]*$/)
export const SCRIPT_TEXT_MAX_CHARS = 1_000_000
export const ScriptDocumentContentSchema = z.string().max(SCRIPT_TEXT_MAX_CHARS)
export const ScriptIsoDateTimeSchema = z.string().datetime()
export const ScriptCursorSchema = z.string().trim().min(1).max(2_000)
export const ScriptPageLimitSchema = z.coerce.number().int().min(1).max(50).default(20)
