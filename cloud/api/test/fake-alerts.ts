import { AlertDeliveryError, type AlertChannel, type OperatorAlert } from '../src/ops/alerts.ts'

/** In-memory alert channel for deterministic unit and integration tests. */
export class FakeAlertChannel implements AlertChannel {
  readonly sent: OperatorAlert[] = []
  #failuresRemaining = 0

  /** Rejects the next `count` delivery attempts with `AlertDeliveryError`. */
  failNext(count = 1): void {
    this.#failuresRemaining = count
  }

  /** Deduplicated view keyed by `dedupe_key`, retaining the latest payload for each key. */
  deduplicated(): Map<string, OperatorAlert> {
    return new Map(this.sent.map(alert => [alert.dedupe_key, alert]))
  }

  async send(alert: OperatorAlert): Promise<void> {
    if (this.#failuresRemaining > 0) {
      this.#failuresRemaining--
      throw new AlertDeliveryError(503)
    }
    this.sent.push(alert)
  }
}
