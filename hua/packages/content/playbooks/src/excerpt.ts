/** @param text - 原文创建版本。 */
export function excerpt(text: string): string {
  for (const line of text.split('\n')) {
    const value = line.replace(/^\s*#+\s*/, '').trim()
    if (value) return value.slice(0, 200)
  }
  return ''
}
