/**
 * Package-private workspace entity: the single {@link Workspace}
 * implementation. Holds a record snapshot that is swapped in place after each
 * durable mutation. Directory identity refreshes preserve `updatedAt`.
 * Not re-exported from the package entrypoint — consumers see only the
 * `Workspace` interface.
 * @module @deepseek-ai/dsh-workspace/src/entity
 */

import { stat } from 'node:fs/promises'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { WorkspaceRecord } from './spec.ts'
import type { Workspace, WorkspaceId } from './types.ts'
import { directoryKey, realpathNormalize } from './paths.ts'

/** An insertSessionBefore request named a session or anchor not on the account (storage failures stay plain errors). */
export class WorkspaceMoveInvalidError extends Error {
  /**
   * @param message - Which id was unaccounted and where.
   */
  constructor(message: string) {
    super(message)
    this.name = 'WorkspaceMoveInvalidError'
  }
}

/** The registry owns durable writes, session ownership transfers and the header index. */
export interface WorkspaceEntityHost {
  /**
   * Resolve the open `workspaces` table.
   * @returns the table; throws while the registry has not started yet.
   */
  table(): KvTable<WorkspaceId, WorkspaceRecord>

  /**
   * Serialize member additions and removals with relocations and transfers.
   * @param entity - Registered workspace receiving the request.
   * @param id - Session whose membership changes.
   * @param attach - Whether to register or remove this member.
   */
  changeMembership(entity: WorkspaceEntity, id: SessionId, attach: boolean): Promise<void>

  /**
   * Read one stored session header for attach validation.
   * @param id - The session whose header to read.
   * @returns the header; rejects when session persistence is absent or holds
   * no session with this id.
   */
  readSessionHeader(id: SessionId): Promise<SessionHeader>

  /**
   * A temporary read failure leaves the account intact without a cached header.
   * @param id - Registered member.
   * @returns The cached header when available.
   */
  sessionHeader(id: SessionId): SessionHeader | undefined
}

/** Chain-slot abort sentinel thrown by the update fn when the record needs no change; only `mutate` observes it. */
const unchangedSentinel = new Error('workspace record unchanged (internal sentinel)')

/** The single {@link Workspace} implementation; constructed only by the registry. */
export class WorkspaceEntity implements Workspace {
  private record: WorkspaceRecord

  /**
   * @param host - Registry-owned table, membership queue and header reads.
   * @param id - The record's stable id.
   * @param record - The validated record snapshot loaded or just written.
   */
  constructor(
    private readonly host: WorkspaceEntityHost,
    readonly id: WorkspaceId,
    record: WorkspaceRecord,
  ) {
    this.record = record
  }

  get path(): string {
    return this.record.path
  }

  get title(): string {
    return this.record.title
  }

  get createdAt(): string {
    return this.record.createdAt
  }

  get updatedAt(): string {
    return this.record.updatedAt
  }

  get sessionIds(): readonly SessionId[] {
    return this.record.sessionIds.slice()
  }

  /** Reads the registry's startup and attach-time header index without persistence I/O. */
  getSessionHeaders(): readonly SessionHeader[] {
    return this.record.sessionIds.flatMap(id => this.host.sessionHeader(id) ?? [])
  }

  /**
   * Called under the registry write queue after directory and ownership checks.
   * @param path - Canonical replacement directory.
   * @param directoryKey - Filesystem identity when available.
   */
  async relocate(path: string, directoryKey: string | undefined): Promise<void> {
    await this.mutate((record) => {
      const previousPaths = new Set([...(record.previousPaths ?? []), record.path])
      // Reject new registrations through former aliases even if they point to the new root.
      for (const { cwd } of this.getSessionHeaders()) {
        if (cwd !== undefined) previousPaths.add(cwd)
      }
      return { ...record, path, directoryKey, previousPaths: [...previousPaths] }
    })
  }

  async setTitle(title: string): Promise<void> {
    await this.mutate(record => ({ ...record, title }))
  }

  attachSession(sessionId: SessionId): Promise<void> {
    return this.host.changeMembership(this, sessionId, true)
  }

  /**
   * Only new members need directory validation. The registry serializes this check with relocation.
   * @param sessionId - New member whose header must name the current directory.
   */
  async validateAttachment(sessionId: SessionId): Promise<void> {
    const header = await this.host.readSessionHeader(sessionId)
    if (header.cwd === undefined) {
      throw new Error(
        `cannot attach session '${sessionId}' to workspace '${this.record.path}': `
        + 'its stored header carries no cwd to validate against',
      )
    }
    if (header.cwd !== this.record.path && this.record.previousPaths?.includes(header.cwd)) {
      throw new Error(`cannot attach session '${sessionId}' from former workspace path '${header.cwd}'`)
    }
    let cwd: string
    try {
      cwd = await realpathNormalize(header.cwd)
    } catch (error) {
      throw new Error(
        `cannot attach session '${sessionId}' to workspace '${this.record.path}': `
        + `its cwd '${header.cwd}' does not resolve, so it cannot be validated`,
        { cause: error },
      )
    }
    if (!(await stat(cwd)).isDirectory()) {
      throw new Error(
        `cannot attach session '${sessionId}' to workspace '${this.record.path}': `
        + `its cwd '${header.cwd}' is not a directory`,
      )
    }
    if (cwd !== this.record.path) {
      throw new Error(
        `cannot attach session '${sessionId}' to workspace '${this.record.path}': `
        + `its cwd resolves to '${cwd}'`,
      )
    }
    if (await this.status() !== 'ok') throw new Error('Cannot attach a session to a missing workspace directory')
  }

  /**
   * Apply an already validated registration under the registry write queue.
   * @param sessionId - Validated member to prepend.
   */
  async addMember(sessionId: SessionId): Promise<void> {
    await this.mutate(record => ({ ...record, sessionIds: [sessionId, ...record.sessionIds] }))
  }

  async insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void> {
    await this.mutate((record) => {
      if (!record.sessionIds.includes(sessionId)) {
        throw new WorkspaceMoveInvalidError(
          `cannot move session '${sessionId}' in workspace '${record.path}': the session is not accounted`,
        )
      }
      if (beforeSessionId !== undefined && !record.sessionIds.includes(beforeSessionId)) {
        throw new WorkspaceMoveInvalidError(
          `cannot move session '${sessionId}' before '${beforeSessionId}' in workspace '${record.path}': `
          + 'the anchor session is not accounted',
        )
      }
      if (beforeSessionId === sessionId) return record
      const without = record.sessionIds.filter(id => id !== sessionId)
      const at = beforeSessionId === undefined ? without.length : without.indexOf(beforeSessionId)
      const sessionIds = [...without.slice(0, at), sessionId, ...without.slice(at)]
      return sessionIds.every((id, index) => id === record.sessionIds[index])
        ? record
        : { ...record, sessionIds }
    })
  }

  detachSession(sessionId: SessionId): Promise<void> {
    return this.host.changeMembership(this, sessionId, false)
  }

  /**
   * Remove one registration during explicit detach or transfer recovery.
   * @param sessionId - Member to remove without deleting its log.
   */
  async removeMember(sessionId: SessionId): Promise<void> {
    await this.mutate(record => record.sessionIds.includes(sessionId)
      ? { ...record, sessionIds: record.sessionIds.filter(id => id !== sessionId) }
      : record)
  }

  async status(): ReturnType<Workspace['status']> {
    const { path } = this.record
    let key: string | undefined
    try {
      key = await directoryKey(path)
    } catch (error) {
      if (error instanceof Error && 'code' in error && (error.code === 'EPERM' || error.code === 'EACCES')) {
        return 'permission-denied'
      }
      return 'missing-dir'
    }
    await this.rememberDirectory(path, key)
    return 'ok'
  }

  /**
   * Refresh a live directory identity only while the probed path still belongs to this registration.
   * @param path - Canonical path that was checked.
   * @param key - Current filesystem identity, if available.
   */
  async rememberDirectory(path: string, key: string | undefined): Promise<void> {
    if (this.record.directoryKey === key) return
    await this.mutate(record => record.path === path && record.directoryKey !== key
      ? { ...record, directoryKey: key }
      : record, 'preserve')
  }

  /** Apply the timestamp policy in the write slot and publish only after durability. */
  private async mutate(
    fn: (record: WorkspaceRecord) => WorkspaceRecord,
    timestamp: 'advance' | 'preserve' = 'advance',
  ): Promise<void> {
    let next: WorkspaceRecord
    try {
      next = await this.host.table().update(this.id, (current) => {
        const changed = fn(current)
        if (changed === current) throw unchangedSentinel
        return timestamp === 'preserve' ? changed : { ...changed, updatedAt: new Date().toISOString() }
      })
    } catch (error) {
      if (error === unchangedSentinel) return
      throw error
    }
    this.record = next
  }
}
