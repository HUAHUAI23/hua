/** 故事资料与单次写作意见共用的文字附件读取。 */

/**
 * @param source - 作者选取的文本或 Markdown 文件。
 * @returns 完整的 UTF-8 正文。格式错误、空文件或二进制内容由调用方显示附件错误。
 */
export async function readWritingAttachment(source: File): Promise<string> {
  if (!/\.(txt|md|markdown)$/i.test(source.name)) throw new Error('Unsupported attachment type')
  const content = new TextDecoder('utf-8', { fatal: true }).decode(await source.arrayBuffer())
  if (!content.trim() || content.includes('\0')) throw new Error('Invalid attachment text')
  return content
}
