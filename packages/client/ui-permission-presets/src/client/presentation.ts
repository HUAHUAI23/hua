import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PresetOption } from '@deepseek-ai/dsh-permission-presets/client'
import { en, type PERMISSION_ACCESS_NS } from './locales.ts'

/** Machine value of the preset that requires an explicit GUI risk gate. */
export const FULL_ACCESS_PRESET = 'danger-full-access'

/** Machine value of the experimental current-session review preset. */
export const AUTO_REVIEW_PRESET = 'auto'

/** Locale dictionary key for a built-in permission preset label. */
export type PermissionPresetLabelKey =
  | 'preset.readOnly'
  | 'preset.workspaceWrite'
  | 'preset.fullAccess'

const PRESET_LABEL_KEYS = new Map<string, PermissionPresetLabelKey>([
  ['read-only', 'preset.readOnly'],
  ['workspace-write', 'preset.workspaceWrite'],
  [FULL_ACCESS_PRESET, 'preset.fullAccess'],
])

const DEFAULT_PRESET_LABELS: Record<PermissionPresetLabelKey, string> = {
  'preset.readOnly': en['preset.readOnly'],
  'preset.workspaceWrite': en['preset.workspaceWrite'],
  'preset.fullAccess': en['preset.fullAccess'],
}

/**
 * Convert conventional kebab-case preset names into user-facing title case.
 * @param name - host-supplied preset label or key.
 * @returns the title-cased conventional key, or a non-kebab label unchanged.
 */
export function displayPresetName(name: string): string {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return name
  return name.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

function builtInLabelKey(value: string, name: string): PermissionPresetLabelKey | undefined {
  const key = PRESET_LABEL_KEYS.get(value)
  if (key !== undefined && (name === value || name === DEFAULT_PRESET_LABELS[key])) return key
  return undefined
}

/**
 * Render a permission preset under its product label.
 * @param value - preset machine value.
 * @param name - host-supplied preset name.
 * @param t - optional locale dictionary lookup for built-in product labels.
 * @returns the built-in product label or the conventional display name.
 */
export function displayPermissionPreset(
  value: string,
  name: string,
  t?: (key: PermissionPresetLabelKey) => string,
): string {
  const key = builtInLabelKey(value, name)
  if (key === undefined) return displayPresetName(name)
  return t?.(key) ?? DEFAULT_PRESET_LABELS[key]
}

/** Localized session-specific copy for the standard write preset. */
export interface WritePresetCopy {
  readonly label: string
  readonly detail: string
}

/**
 * @param option - preset from the session catalog.
 * @param t - current access-mode translations.
 * @param write - session-specific wording for the built-in write preset.
 * @returns the label and detail shared by the composer and permission command.
 */
export function sessionPresetCopy(
  option: PresetOption,
  t: TranslateNS<typeof PERMISSION_ACCESS_NS>,
  write?: WritePresetCopy,
): { label: string; detail?: string } {
  if (option.value === AUTO_REVIEW_PRESET) return { label: t('auto.label'), detail: t('auto.description') }
  if (write && builtInLabelKey(option.value, option.name) === 'preset.workspaceWrite') return write
  return {
    label: displayPermissionPreset(option.value, option.name, t),
    ...(option.description !== undefined && { detail: option.description }),
  }
}
