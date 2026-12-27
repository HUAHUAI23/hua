/** One uninterrupted minute of Host and main document availability confirms the installed version. */
export class StartupConfirmation {
  private timer: ReturnType<typeof setTimeout> | undefined
  private loaded = false
  private ready = false
  private finished = false

  /** @param confirm - Persist the healthy version in the Host before clearing the shell handoff. */
  constructor(private readonly confirm: () => Promise<void>) {}

  /** @param ready - Whether the current Host accepts requests. */
  hostReady(ready: boolean): void {
    this.ready = ready
    this.sync()
  }

  /** @param loaded - False on main document replacement, renderer exit or window destruction. */
  windowLoaded(loaded: boolean): void {
    this.loaded = loaded
    this.sync()
  }

  /** Fatal recovery and shutdown permanently disarm this launch. */
  dispose(): void {
    this.finished = true
    clearTimeout(this.timer)
  }

  private sync(): void {
    if (this.finished) return
    if (!this.ready || !this.loaded) {
      clearTimeout(this.timer)
      this.timer = undefined
    } else if (!this.timer) {
      this.timer = setTimeout(() => {
        this.finished = true
        void this.confirm().catch((error: unknown) => {
          console.error('desktop: startup confirmation failed, retaining installation record', error)
        })
      }, 60_000)
      this.timer.unref()
    }
  }
}
