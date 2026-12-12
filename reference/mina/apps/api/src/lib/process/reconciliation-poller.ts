/** Bounds historical gap scans independently of the scheduler's ordinary tick frequency. */
export class ReconciliationPoller {
  private nextAt = 0
  private emptyPasses = 0
  private running = false

  constructor(
    private readonly clock: () => number = Date.now,
    private readonly random: () => number = Math.random,
    private readonly minimumMs = 60_000,
    private readonly maximumMs = 300_000,
  ) {}

  async run(scan: () => Promise<boolean>): Promise<void> {
    if (this.running || this.clock() < this.nextAt) return
    this.running = true
    let found = false
    try {
      found = await scan()
    } finally {
      this.emptyPasses = found ? 0 : Math.min(this.emptyPasses + 1, 10)
      const delay = this.minimumMs * 2 ** Math.max(0, this.emptyPasses - 1)
      this.nextAt = this.clock() + Math.min(this.maximumMs, delay * (0.9 + this.random() * 0.2))
      this.running = false
    }
  }
}
