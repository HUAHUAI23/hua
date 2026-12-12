/** Equal jitter avoids a simultaneous reconnect storm and repeated short-lived opens. */
export class RealtimeReconnectDelay {
  #attempt = 0
  #openedAt: number | undefined
  constructor(private readonly random = Math.random, private readonly now = Date.now) {}
  opened(): void { this.#openedAt = this.now() }
  next(): number {
    if (this.#openedAt !== undefined && this.now() - this.#openedAt >= 10_000) this.#attempt = 0
    this.#openedAt = undefined
    const ceiling = Math.min(30_000, 1000 * 2 ** Math.min(this.#attempt++, 5))
    return Math.floor(ceiling * (0.5 + this.random() * 0.5))
  }
}

export const realtimeTerminalCloseCodes = new Set([1002, 1003, 1007, 1008, 1009])
