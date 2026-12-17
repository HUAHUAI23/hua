/** In-memory style profile service for contract tests and consumers. */
import {
  parseStyleProfileInput, StyleProfileError, StyleProfileInputSchema, newStyleProfileId,
  type StyleProfile, type StyleProfileScope, type StyleProfiles,
} from './contract.ts'

function key(scope: StyleProfileScope): string {
  return `${scope.kind}:${scope.id}`
}

/** @returns An isolated style profile service with the same revision semantics as SQLite. */
export function createFakeStyleProfiles(): StyleProfiles {
  const profiles = new Map<string, StyleProfile>()
  return {
    read(scope) {
      const profile = profiles.get(key(scope))
      return profile ? structuredClone(profile) : undefined
    },
    save(scope, input, expectedRev) {
      const parsed = StyleProfileInputSchema.safeParse(input)
      if (!parsed.success || (expectedRev !== null && (!Number.isSafeInteger(expectedRev) || expectedRev < 1))) {
        throw new StyleProfileError('HUA_STYLE_PROFILE_INVALID_INPUT')
      }
      const current = profiles.get(key(scope))
      const currentRev = current?.rev ?? null
      if (expectedRev !== currentRev) throw new StyleProfileError('HUA_STYLE_PROFILE_REV_CONFLICT', currentRev)
      const now = Date.now()
      const saved: StyleProfile = {
        id: current?.id ?? newStyleProfileId(), scope: structuredClone(scope), ...parseStyleProfileInput(parsed.data),
        rev: (current?.rev ?? 0) + 1, createdAt: current?.createdAt ?? now, updatedAt: now,
      }
      profiles.set(key(scope), saved)
      return structuredClone(saved)
    },
  }
}
