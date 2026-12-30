/** SQLite-backed style profile service with atomic revision checks. */
import type { HuaDb, SqliteRow, SqliteSession } from '@hua/db'
import { isUuidV7, type CanvasId, type ProjectId } from '@hua/ids'
import {
  parseStyleProfileInput, StyleProfileError, StyleProfileInputSchema, newStyleProfileId,
  type StyleProfile, type StyleProfileInput, type StyleProfileScope, type StyleProfiles,
} from './contract.ts'

function text(value: unknown): string {
  if (typeof value !== 'string') throw new StyleProfileError('HUA_STYLE_PROFILE_STORAGE_FAILED')
  return value
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new StyleProfileError('HUA_STYLE_PROFILE_STORAGE_FAILED')
  return value
}

function scope(row: SqliteRow): StyleProfileScope {
  const kind = text(row.scope_kind)
  const id = text(row.scope_id)
  if (!isUuidV7(id) || (kind !== 'project' && kind !== 'canvas')) {
    throw new StyleProfileError('HUA_STYLE_PROFILE_STORAGE_FAILED')
  }
  if (kind === 'project') return { kind, id: id as ProjectId }
  return { kind, id: id as CanvasId }
}

function parseInput(value: unknown): StyleProfileInput {
  if (typeof value !== 'string') throw new StyleProfileError('HUA_STYLE_PROFILE_STORAGE_FAILED')
  try {
    return parseStyleProfileInput(JSON.parse(value))
  } catch (error) {
    throw new StyleProfileError('HUA_STYLE_PROFILE_STORAGE_FAILED', undefined, { cause: error })
  }
}

function fromRow(row: SqliteRow): StyleProfile {
  const id = text(row.id)
  if (!isUuidV7(id)) throw new StyleProfileError('HUA_STYLE_PROFILE_STORAGE_FAILED')
  return {
    id: id as StyleProfile['id'],
    scope: scope(row),
    ...parseInput(row.profile_json),
    rev: integer(row.rev),
    createdAt: integer(row.created_at),
    updatedAt: integer(row.updated_at),
  }
}

function validateScope(value: StyleProfileScope): void {
  if (!isUuidV7(value.id)) throw new StyleProfileError('HUA_STYLE_PROFILE_INVALID_INPUT')
}

function validateExpectedRev(value: number | null): void {
  if (value !== null && (!Number.isSafeInteger(value) || value < 1)) {
    throw new StyleProfileError('HUA_STYLE_PROFILE_INVALID_INPUT')
  }
}

/** Create a service over the registered style profile table. */
export function createStyleProfilesService(database: HuaDb, imageChanged?: (scope: StyleProfileScope) => void): StyleProfiles {
  function read(scopeValue: StyleProfileScope): StyleProfile | undefined {
    validateScope(scopeValue)
    return database.read(session => {
      const row = session.get(
        'SELECT * FROM style_profiles WHERE scope_kind=? AND scope_id=? AND deleted_at IS NULL',
        [scopeValue.kind, scopeValue.id],
      )
      return row ? fromRow(row) : undefined
    })
  }

  function save(scopeValue: StyleProfileScope, input: StyleProfileInput, expectedRev: number | null): StyleProfile {
    validateScope(scopeValue)
    validateExpectedRev(expectedRev)
    const parsed = StyleProfileInputSchema.safeParse(input)
    if (!parsed.success) throw new StyleProfileError('HUA_STYLE_PROFILE_INVALID_INPUT', undefined, { cause: parsed.error })
    const result = database.transaction(session => {
      const current = session.get(
        'SELECT * FROM style_profiles WHERE scope_kind=? AND scope_id=? AND deleted_at IS NULL',
        [scopeValue.kind, scopeValue.id],
      )
      const currentRev = current ? integer(current.rev) : null
      if (expectedRev !== currentRev) {
        throw new StyleProfileError('HUA_STYLE_PROFILE_REV_CONFLICT', currentRev)
      }
      const id = current ? text(current.id) : newStyleProfileId()
      session.writeSyncable('style_profiles', {
        id,
        scope_kind: scopeValue.kind,
        scope_id: scopeValue.id,
        profile_json: JSON.stringify(parseStyleProfileInput(parsed.data)),
      })
      const saved = session.get('SELECT * FROM style_profiles WHERE id=?', [id])
      if (!saved) throw new StyleProfileError('HUA_STYLE_PROFILE_STORAGE_FAILED')
      const previous = current && fromRow(current).image
      const profile = fromRow(saved)
      return { profile, changed: previous?.prompt !== profile.image.prompt || previous.negativePrompt !== profile.image.negativePrompt }
    })
    if (result.changed) imageChanged?.(result.profile.scope)
    return result.profile
  }

  return { read, save }
}

/** Read a nullable row without exposing SQLite-specific types to consumers. */
export function readStyleProfileRow(session: SqliteSession, scopeValue: StyleProfileScope): StyleProfile | undefined {
  const row = session.get(
    'SELECT * FROM style_profiles WHERE scope_kind=? AND scope_id=? AND deleted_at IS NULL',
    [scopeValue.kind, scopeValue.id],
  )
  return row ? fromRow(row) : undefined
}
