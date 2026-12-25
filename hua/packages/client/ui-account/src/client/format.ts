/** 账号页的金额、额度、容量与时间格式。输入为 Host 快照中的十进制字符串和 Unix 毫秒。 */

const GIB = 1024 ** 3
const MIB = 1024 ** 2

/** Locale-bound formatters for one render. */
export interface AccountFormat {
  /** 额度最小单位的整数字符串，超出安全整数时仍保持精度。 */
  readonly credits: (value: string) => string
  /** 流水变动，入账带正号。 */
  readonly signedCredits: (value: string) => string
  /** 以分为单位的人民币价格。 */
  readonly price: (minor: string) => string
  /** 字节数，按 1024 换算为 GB 或 MB。 */
  readonly bytes: (value: string) => string
  readonly date: (at: number) => string
  readonly dateTime: (at: number) => string
}

/**
 * 构造当前语言的格式器。
 * @param locale - 界面语言 id。
 * @returns 金额、额度、容量与时间格式器。
 */
export function accountFormat(locale: string): AccountFormat {
  const tag = locale === 'zh' ? 'zh-CN' : locale
  const integer = new Intl.NumberFormat(tag)
  const signed = new Intl.NumberFormat(tag, { signDisplay: 'exceptZero' })
  const price = new Intl.NumberFormat(tag, { style: 'currency', currency: 'CNY' })
  const unit = (name: 'gigabyte' | 'megabyte') =>
    new Intl.NumberFormat(tag, { style: 'unit', unit: name, maximumFractionDigits: 2 })
  const date = new Intl.DateTimeFormat(tag, { dateStyle: 'medium' })
  const dateTime = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' })
  return {
    credits: value => integer.format(BigInt(value)),
    signedCredits: value => signed.format(BigInt(value)),
    price: minor => price.format(Number(minor) / 100),
    bytes: value => {
      const size = Number(value)
      return size > 0 && size < GIB ? unit('megabyte').format(size / MIB) : unit('gigabyte').format(size / GIB)
    },
    date: at => date.format(at),
    dateTime: at => dateTime.format(at),
  }
}
