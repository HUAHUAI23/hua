/** Pure domain helpers for knowledge collection filtering, preset grouping, and form validation. */

import type { Collection } from '@hua/knowledge/types'
import type { PromptPreset, PromptPresetInput } from '@hua/prompt-presets/types'
import type { FreeChatLocaleKey } from './locales.ts'

const MAX_BYTES = 64 * 1024
const PLACEHOLDER_RE = /\{\{([^{}]*)\}\}|\{\{|\}\}/gu
const VARIABLE_RE = /^[\p{L}_][\p{L}\p{N}_]{0,63}$/u
const FILE_NAME_RE = /^[^/\\:]+\.(?:txt|md|markdown)$/iu
const encoder = new TextEncoder()

/** Grouped presets under one category heading. */
export interface PresetCategoryGroup {
  readonly category: string
  readonly presets: readonly PromptPreset[]
}

/** Validation outcome for template placeholder inspection. */
export type TemplateVariableParseResult =
  | { readonly ok: true; readonly variables: readonly string[] }
  | { readonly ok: false; readonly errorKey: FreeChatLocaleKey }

/** Input values for the quick text import form. */
export interface QuickImportFormValues {
  readonly kind: 'text' | 'file'
  readonly name: string
  readonly text: string
}

/**
 * Filter knowledge collections by case-insensitive name match.
 * @param collections - Live collections returned by `@hua/knowledge`.
 * @param query - User search text.
 * @returns Matching collections in their original order.
 */
export function filterCollections(
  collections: readonly Collection[],
  query: string,
): readonly Collection[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return collections
  return collections.filter(item => item.name.toLowerCase().includes(needle))
}

/**
 * Filter presets by name, category, or template and group them by category.
 * Built-in presets appear before custom presets within each category.
 * @param presets - Prompt presets returned by `@hua/prompt-presets`.
 * @param query - User search text.
 * @returns Non-empty category groups preserving first-seen category order.
 */
export function groupPresetsByCategory(
  presets: readonly PromptPreset[],
  query: string,
): readonly PresetCategoryGroup[] {
  const needle = query.trim().toLowerCase()
  const filtered = needle
    ? presets.filter(item =>
      item.name.toLowerCase().includes(needle)
      || item.category.toLowerCase().includes(needle)
      || item.template.toLowerCase().includes(needle))
    : presets

  const byCategory = new Map<string, PromptPreset[]>()
  for (const item of filtered) {
    const bucket = byCategory.get(item.category)
    if (bucket) {
      bucket.push(item)
    } else {
      byCategory.set(item.category, [item])
    }
  }

  const groups: PresetCategoryGroup[] = []
  for (const [category, items] of byCategory) {
    const ordered = [
      ...items.filter(item => item.builtin),
      ...items.filter(item => !item.builtin),
    ]
    groups.push({ category, presets: ordered })
  }
  return groups
}

/**
 * Show variable names in previews without changing the editable or rendered template.
 * @param template - Preset template.
 * @returns Text with placeholder delimiters removed.
 */
export function presetPreview(template: string): string {
  return template.replace(PLACEHOLDER_RE, '$1')
}

/**
 * Extract unique `{{variable}}` placeholders in first-appearance order and verify syntax and size.
 * Mirrors `@hua/prompt-presets` template rules on the client for immediate feedback.
 * @param template - Raw template string.
 * @returns Parsed variable list or a locale error key.
 */
export function extractTemplateVariables(template: string): TemplateVariableParseResult {
  if (encoder.encode(template).byteLength > MAX_BYTES) {
    return { ok: false, errorKey: 'validationPresetTemplateLimit' }
  }
  const seen = new Set<string>()
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    const key = match[1]?.trim()
    if (!key || !VARIABLE_RE.test(key)) {
      return { ok: false, errorKey: 'validationPresetPlaceholder' }
    }
    seen.add(key)
  }
  return { ok: true, variables: [...seen] }
}

/**
 * Validate a knowledge collection name.
 * @param input - Raw collection name.
 * @returns Locale error key, or `null` when valid.
 */
export function validateCollectionName(input: string): FreeChatLocaleKey | null {
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > 255 || /[\0\r\n]/u.test(trimmed)) {
    return 'validationCollectionName'
  }
  return null
}

/**
 * Validate quick text import form fields before calling `knowledge.importEntry`.
 * @param values - Entry kind, title/file name, and body text.
 * @returns Locale error key, or `null` when valid.
 */
export function validateImportForm(values: QuickImportFormValues): FreeChatLocaleKey | null {
  const name = values.name.trim()
  if (!name || name.length > 255 || /[\0\r\n]/u.test(name)) {
    return 'validationImportName'
  }
  if (values.kind === 'file' && !FILE_NAME_RE.test(name)) {
    return 'validationImportFileName'
  }
  const body = values.text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
  if (!body.trim() || body.includes('\0')) {
    return 'validationImportTextRequired'
  }
  if (encoder.encode(body).byteLength > MAX_BYTES) {
    return 'validationImportTextLimit'
  }
  return null
}

/**
 * Validate a custom prompt preset form before create or update.
 * @param input - Preset name, category, and template.
 * @returns Locale error key, or `null` when valid.
 */
export function validatePresetForm(input: PromptPresetInput): FreeChatLocaleKey | null {
  const name = input.name.trim()
  if (!name || name.length > 128 || name.includes('\0')) {
    return 'validationPresetName'
  }
  const category = input.category.trim()
  if (!category || category.length > 64 || category.includes('\0')) {
    return 'validationPresetCategory'
  }
  if (!input.template.trim() || input.template.includes('\0')) {
    return 'validationPresetTemplateRequired'
  }
  const parsed = extractTemplateVariables(input.template)
  return parsed.ok ? null : parsed.errorKey
}

/**
 * Build the exact variable map required by `promptPresets.render` / `freeChat.setPreset`.
 * @param variables - Declared preset variables.
 * @param draft - Current form values keyed by variable name.
 * @returns Record containing exactly the declared variables as strings.
 */
export function buildPresetVariableValues(
  variables: readonly string[],
  draft: Readonly<Record<string, string>>,
): Record<string, string> {
  const values: Record<string, string> = {}
  for (const key of variables) {
    values[key] = draft[key] ?? ''
  }
  return values
}

/**
 * Extract a user-facing error message from an unknown rejection value.
 * @param error - Caught error value.
 * @param fallback - Localized fallback message.
 * @returns Non-empty message string.
 */
export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message
  }
  return fallback
}
