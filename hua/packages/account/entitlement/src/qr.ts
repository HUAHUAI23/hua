/** 把收款内容编码为二维码图形。支付链接只留在 Host，界面只收到要画的方块。 */
import { encode } from 'uqr'

/** 可直接放进 SVG 的二维码。 */
export interface QrImage {
  /** 每边的模块数，即 viewBox 的边长。 */
  readonly size: number
  /** 深色模块的 SVG 路径。 */
  readonly path: string
}

/**
 * 编码方式移植自 mina `PaymentQrCode.tsx`。
 * @param content - 渠道返回的收款内容。
 * @returns 不含边距的二维码图形，留白由界面提供。
 */
export function qrImage(content: string): QrImage {
  const { data, size } = encode(content, { ecc: 'M', border: 0 })
  let path = ''
  data.forEach((row, y) => { row.forEach((dark, x) => { if (dark) path += `M${String(x)} ${String(y)}h1v1h-1z` }) })
  return { size, path }
}
