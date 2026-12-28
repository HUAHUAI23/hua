/** 从用户原话中识别完整路径，供新建工作区核对目录。有歧义时宁可不认，由用户加引号重发。 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

type PathRules = typeof posix

const QUOTES: Readonly<Record<string, string>> = { '“': '”', '‘': '’', '「': '」', '『': '』', '"': '"', '\'': '\'', '`': '`' }
const BRACKETS: Readonly<Record<string, string>> = { '（': '）', '(': ')', '【': '】', '[': ']', '《': '》', '〈': '〉' }
const PAIRS: Readonly<Record<string, string>> = { ...QUOTES, ...BRACKETS }
const CLOSERS = '”’」』）)】]》〉'
const STOPS = '，。；：！？、…'
/** 正则字符组内容：路径前后可能紧挨的空白、标点、引号与括号。 */
const DELIMITERS = String.raw`\s,;“”‘’「」『』"'\x60（）()【】\[\]《》〈〉${STOPS}`
const ROOT = String.raw`~[\\/]|[A-Za-z]:[\\/](?![\\/])|\\\\[^\\/\s]|\/(?![\/\s])`

const URL_TEXT = new RegExp(String.raw`[a-z][a-z\d+.-]*:\/\/[^\s<>"'\x60${STOPS}${CLOSERS.replace(']', String.raw`\]`)}]*`, 'giu')
/** 路径须在标点后开始，或紧跟不含斜杠的非英文文字，如「放到/home」。 */
const PATH_START = new RegExp(String.raw`(?<=(?:^|[${DELIMITERS}])(?:[^${DELIMITERS}\\/]*[^\x00-\x7f]:?)?)(?:${ROOT})`, 'gu')
const NEXT_START = new RegExp(String.raw`\s+(?:${ROOT})`, 'uy')
/** 路径后隔着空格的常见接续语。其他文字可能是目录名的一部分，不在此截断。 */
const FOLLOWING = /\s+(?:(?:(?:这个|那个)?(?:目录|文件夹)|[里下])(?:面|边)?(?=$|[\s,.;!?新建开做拍制创继是])|[和或吧](?=$|\s)|或者|然后)/u

/** @returns 引号内容的结束位置，没有成对的引号时为 -1。 */
function quoteEnd(line: string, start: number): number {
  const closer = QUOTES[line[start - 1] ?? '']
  if (!closer) return -1
  let end = line.indexOf(closer, start)
  // Bob's 中的撇号不是结束引号。
  while (end >= 0 && /["'`]/u.test(closer) && /[A-Za-z\d]/u.test(line[end + 1] ?? '')) end = line.indexOf(closer, end + 1)
  return end
}

/** @returns 未加引号的路径可能延伸到的位置，无法判断时为 -1。 */
function plainEnd(line: string, start: number): number {
  let index = start
  for (; index < line.length; index += 1) {
    const char = line.charAt(index)
    const afterSeparator = index > start && /[\\/]/u.test(line.charAt(index - 1))
    if (/\s/u.test(char)) {
      NEXT_START.lastIndex = index
      if (NEXT_START.test(line)) return index
    } else if (/["'`]/u.test(char)) {
      const word = /[\p{L}\p{N}]/u.test(line[index + 1] ?? '')
      if (char === '\'' && (!line.slice(0, start).includes(char) || (!afterSeparator && word))) continue
      return afterSeparator && word ? -1 : index
    } else if (CLOSERS.includes(char) || STOPS.includes(char)) {
      return index
    } else {
      const closer = PAIRS[char]
      if (closer) index = line.indexOf(closer, index + 1)
      if (index < 0) return -1
    }
  }
  return index
}

/** 去掉末段之后的接续语和英文标点。 */
function trimPlain(path: string): string {
  const name = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1
  const following = FOLLOWING.exec(path.slice(name))
  return (following ? path.slice(0, name + following.index) : path).trimEnd().replace(/(?<=[^\\/.\s])[.,;:!?]+$/u, '')
}

/**
 * 每处路径只有一种读法，网址与普通文字中的斜杠不算路径。
 * @param text - 用户消息正文。
 * @returns 用户写出的完整路径，保持原文写法。
 */
export function writtenPaths(text: string): string[] {
  const paths: string[] = []
  for (const line of text.replace(URL_TEXT, '\n').split(/[\r\n\u2028\u2029]+/u)) {
    PATH_START.lastIndex = 0
    for (let match = PATH_START.exec(line); match; match = PATH_START.exec(line)) {
      const quoted = quoteEnd(line, match.index)
      const end = quoted >= 0 ? quoted : plainEnd(line, match.index)
      if (end < 0) break
      const path = line.slice(match.index, end)
      paths.push(quoted >= 0 ? path : trimPlain(path))
      PATH_START.lastIndex = Math.max(end, match.index + match[0].length)
    }
  }
  return paths
}

/** @returns 展开 `~` 并去掉末尾分隔符的绝对路径，相对路径为 undefined。 */
function absolute(value: string, path: PathRules): string | undefined {
  const expanded = /^~[\\/]/u.test(value) ? path.join(homedir(), value.slice(2)) : value
  if (!path.isAbsolute(expanded)) return undefined
  const normalized = path.normalize(expanded)
  return normalized === path.parse(normalized).root ? normalized : normalized.replace(path.sep === '/' ? /\/+$/u : /\\+$/u, '')
}

/**
 * 核对助手填写的目录是否就是用户写出的某个完整路径。
 * @param texts - 用户在对话中的消息正文。
 * @param directory - 助手填写的目录。
 * @param path - 目录所在系统的路径规则。
 * @returns 可用的绝对路径，或拒绝的原因。
 */
export function writtenDirectory(texts: readonly string[], directory: string, path: PathRules = process.platform === 'win32' ? win32 : posix): { readonly path: string } | { readonly rejected: 'relative' | 'root' | 'unwritten' } {
  const wanted = absolute(directory.trim(), path)
  if (wanted === undefined) return { rejected: 'relative' }
  const { root } = path.parse(wanted)
  if (wanted === root) return { rejected: 'root' }
  // 「/夜」「/help」之类不是路径：没有盘符时，顶层目录须已存在。
  const [top = ''] = wanted.slice(root.length).split(path.sep)
  const known = root !== path.sep || existsSync(path.join(root, top))
  return known && texts.some(text => writtenPaths(text).some(written => absolute(written, path) === wanted))
    ? { path: wanted } : { rejected: 'unwritten' }
}
