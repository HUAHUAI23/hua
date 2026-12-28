/** 资料和文件夹名在三个平台上都能创建，与旧集合导出使用同一套规则。 */

/**
 * 将任意文本改写成可用的文件名主干。
 * @param raw - 不含扩展名的名称。
 * @returns 去除非法字符、保留名和首尾空白后的名称，内容为空时返回「未命名」。
 */
export function safeName(raw: string): string {
  const name = raw.trim().replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').replace(/^\.+/u, '_')
  // 为扩展名和重名后缀留出空间，同时满足按字节计数的文件系统。
  let stem = ''
  for (const point of name) {
    if (Buffer.byteLength(stem + point) > 220) break
    stem += point
  }
  stem = stem.replace(/[. ]+$/u, '') || '未命名'
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(stem) ? '_' + stem : stem
}
