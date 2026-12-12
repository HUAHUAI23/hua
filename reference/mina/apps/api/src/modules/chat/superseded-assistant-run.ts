/**
 * Raised when an assistant attempt finishes but no longer owns its run:
 * a stale requeue handed the run to a second attempt while this one was
 * still working.
 *
 * The losing attempt has nothing to report. Its work is redundant with
 * whatever the owner produced, and surfacing it as a failed save would
 * put an error on a thread that is about to receive a perfectly good
 * reply.
 */
export class SupersededAssistantRunError extends Error {
  constructor(readonly runId: string) {
    super(`Assistant run ${runId} was superseded by another attempt.`)
    this.name = 'SupersededAssistantRunError'
  }
}

/** A conversation rejected queued work before provider submission, after newer input/control. */
export class ConversationRunCancelledError extends Error {
  constructor(readonly runId: string) {
    super(`Conversation run ${runId} no longer needs execution.`)
    this.name = 'ConversationRunCancelledError'
  }
}
