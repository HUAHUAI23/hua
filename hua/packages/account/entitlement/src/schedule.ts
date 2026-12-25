/** 按会员周期中已知的时刻触发权益与余额刷新。服务端没有推送通道，桌面端自己计时。 */
import type { MembershipView } from '@hua/contracts/cloud'

/**
 * 到点后的补读间隔（毫秒）。服务端 worker 到点后才入账，失败时最长 5 分钟重试一次，
 * 所以到点当时读到的余额可能还没有变化。
 */
const FOLLOW_UP_MS = [5_000, 60_000, 300_000] as const

/** `MembershipSchedule` 的构造参数。 */
export interface MembershipScheduleOptions {
  readonly now: () => number
  /** 读取当前账号的会员周期。 */
  readonly read: (signal: AbortSignal) => Promise<MembershipView>
  /** 已知时刻到达，权益与余额需要重读。 */
  readonly onDue: () => void
  /** 读取失败后是否重试及最短等待（毫秒），返回 null 表示等下一次权益刷新再读。 */
  readonly retryDelay: (error: unknown) => number | null
  /** 定时器的最长间隔（毫秒）。休眠期间定时器暂停，醒来后最多晚这么久发现已到点。 */
  readonly checkIntervalMs: number
}

/** 会员或容量包到期、下一次发放额度的时刻。换号、断网和卸载时由调用方 `stop`。 */
export class MembershipSchedule {
  private instants: readonly number[] = []
  private followUps: readonly number[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private retry: ReturnType<typeof setTimeout> | null = null
  private request: AbortController | null = null

  constructor(private readonly options: MembershipScheduleOptions) {}

  /** 重新读取会员周期。读取期间和失败后沿用已知时刻。 */
  refresh(): void {
    this.cancelRead()
    const request = new AbortController()
    this.request = request
    void this.read(request)
  }

  /** 中止读取并清空已知时刻。 */
  stop(): void {
    this.cancelRead()
    this.instants = []
    this.followUps = []
    this.arm()
  }

  private cancelRead(): void {
    this.request?.abort()
    this.request = null
    if (this.retry !== null) clearTimeout(this.retry)
    this.retry = null
  }

  private async read(request: AbortController): Promise<void> {
    let membership: MembershipView
    try {
      membership = await this.options.read(request.signal)
    } catch (error) {
      if (this.request !== request) return
      this.request = null
      const delay = this.options.retryDelay(error)
      if (delay !== null) this.retry = setTimeout(() => { this.refresh() }, delay)
      return
    }
    if (this.request !== request) return
    this.request = null
    this.accept(membership)
  }

  private accept(membership: MembershipView): void {
    const now = this.options.now()
    const known = [membership.endsAt, membership.nextGrantAt, ...membership.addons.map(addon => addon.endsAt)]
      .filter(at => at !== null)
    this.instants = known.filter(at => at > now)
    // 本机认为已到点而服务端仍在返回，说明两边时钟有偏差，继续补读直到服务端也越过这个时刻。
    if (this.instants.length < known.length && this.followUps.length === 0) this.planFollowUps(now)
    this.arm()
  }

  private planFollowUps(now: number): void {
    this.followUps = FOLLOW_UP_MS.map(delay => now + delay)
  }

  private arm(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    const due = Math.min(...this.instants, ...this.followUps)
    if (due === Infinity) return
    const wait = Math.min(this.options.checkIntervalMs, Math.max(0, due - this.options.now()))
    this.timer = setTimeout(() => {
      this.timer = null
      const now = this.options.now()
      if (now >= due) this.fire(now)
      this.arm()
    }, wait)
  }

  private fire(now: number): void {
    const upcoming = this.instants.filter(at => at > now)
    if (upcoming.length < this.instants.length) this.planFollowUps(now)
    else this.followUps = this.followUps.filter(at => at > now)
    this.instants = upcoming
    this.options.onDue()
  }
}
