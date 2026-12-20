/** 可供界面展示的只读快照。时间为 Unix 毫秒，额度和字节数为十进制整数字符串。 */
export interface EntitlementView {
  readonly state: 'empty' | 'valid' | 'grace' | 'expired' | 'invalid'
  readonly refreshing: boolean
  readonly offline: boolean
  readonly plan: string | null
  readonly features: readonly string[]
  readonly quotas: {
    readonly monthlyCredits: string
    readonly concurrency: number
    readonly spaceQuotaBytes: string
  } | null
  readonly expiresAt: number | null
  readonly graceUntil: number | null
  readonly balance: {
    readonly total: string
    readonly held: string
    readonly available: string
    readonly usedThisMonth: string
    readonly asOf: number
  } | null
  readonly balanceStale: boolean
  readonly error: string | null
}
