/** 构建时解析 mina 的 Markdown 模块。标题中的键独立于显示名称和排列位置。 */
import { createHash } from 'node:crypto'

/** 内置模块的正文、默认启用状态和正文摘要。 */
export interface PromptModule {
  readonly key: string
  readonly name: string
  readonly content: string
  readonly isEnabled: boolean
  readonly digest: string
}

/** @param text 已规范化的 UTF-8 文本。 @returns 小写十六进制 SHA-256。 */
export function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * 解析二级标题，保留代码围栏内的示例和标记。
 * @param source 一条链的一种语言的 Markdown。
 * @param file 用于定位错误的相对文件名。
 * @returns 按源文件顺序排列的模块。
 */
export function parseModules(source: string, file: string): PromptModule[] {
  const modules: PromptModule[] = []
  const keys = new Set<string>()
  const names = new Set<string>()
  let current: { key: string, name: string, isEnabled: boolean, lines: string[] } | undefined
  let fence: string | undefined

  function finish(): void {
    if (!current) return
    const { key, name, isEnabled, lines } = current
    const content = lines.join('\n').trim()
    if (!content) throw new Error(`${file}: empty module ${key}`)
    modules.push({ key, name, isEnabled, content, digest: digest(content) })
  }

  for (const line of source.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined
    } else if (marker) {
      fence = marker
    } else if (/^##(?:\s|$)/.test(line)) {
      finish()
      const heading = /^##\s+\[([a-z][a-z0-9-]*)\]\s+(\S.*)$/.exec(line.trimEnd())
      const key = heading?.[1]
      const name = heading?.[2]
      if (!key || !name) throw new Error(`${file}: expected ## [key] name, got ${line}`)
      if (keys.has(key)) throw new Error(`${file}: duplicate module key ${key}`)
      if (names.has(name)) throw new Error(`${file}: duplicate module name ${name}`)
      keys.add(key)
      names.add(name)
      current = { key, name, isEnabled: true, lines: [] }
      continue
    } else if (current && /^<!--\s*enabled:\s*false\s*-->$/i.test(line.trim())) {
      current.isEnabled = false
      continue
    }
    current?.lines.push(line)
  }
  if (fence) throw new Error(`${file}: unclosed code fence`)
  finish()
  if (!modules.some(item => item.isEnabled)) throw new Error(`${file}: no enabled modules`)
  return modules
}
