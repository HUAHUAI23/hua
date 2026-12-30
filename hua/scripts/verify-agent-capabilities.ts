/** Check UI Host methods and Hua tool definitions against the two inventories in AGT-CAP. */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const ROOT = resolve(import.meta.dirname, '../..')
const REGISTRY = 'hua/docs/modules/AGT-CAP.md'
const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node)
  ts.forEachChild(node, child => walk(child, visit))
}

function location(node: ts.Node): string {
  const file = node.getSourceFile()
  return `${relative(ROOT, file.fileName)}:${String(file.getLineAndCharacterOfPosition(node.getStart()).line + 1)}`
}

function literal(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text
  return undefined
}

/** Follow service aliases by symbol, including the reference panel's local variable named remote. */
function collectMethods(file: ts.SourceFile, checker: ts.TypeChecker, methods: Map<string, string>): void {
  function unsupported(node: ts.Node): never {
    throw new Error(`${location(node)} 无法确定 remote 方法，请使用静态成员或字符串字面量联合类型`)
  }

  function bind(name: ts.BindingName, namespace?: string): void {
    if (ts.isObjectBindingPattern(name)) {
      for (const entry of name.elements) {
        const key = literal(entry.propertyName ?? entry.name)
        if (entry.dotDotDotToken || !key) unsupported(entry)
        member(entry.name, key, namespace)
      }
      return
    }
    if (!ts.isIdentifier(name)) unsupported(name)
    const symbol = checker.getSymbolAtLocation(name)
    if (!symbol) unsupported(name)
    walk(file, ref => {
      if (ref !== name && ts.isIdentifier(ref) && ref.text === name.text && checker.getSymbolAtLocation(ref) === symbol) {
        follow(ref, namespace)
      }
    })
  }

  function member(node: ts.Node, key: string, namespace?: string): void {
    if (namespace) {
      methods.set(`${namespace}.${key}`, location(node))
    } else if (key !== '$mount' && key !== '$stream' && key !== '$on') {
      if (ts.isBindingElement(node.parent)) bind(node.parent.name, key)
      else follow(node, key)
    }
  }

  function follow(node: ts.Node, namespace?: string): void {
    const parent = node.parent
    if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
      bind(parent.name, namespace)
    } else if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)
      || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) {
      follow(parent, namespace)
    } else if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
      member(parent, parent.name.text, namespace)
    } else if (ts.isElementAccessExpression(parent) && parent.expression === node) {
      // canvas[edit] narrows to 'undo' | 'redo' in the string branch.
      const type = checker.getTypeAtLocation(parent.argumentExpression)
      for (const item of type.isUnion() ? type.types : [type]) {
        if (!item.isStringLiteral()) unsupported(parent)
        member(parent, item.value, namespace)
      }
    } else {
      unsupported(node)
    }
  }

  walk(file, node => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'remote') follow(node)
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
      && node.argumentExpression.text === 'remote') follow(node)
    if (ts.isBindingElement(node) && literal(node.propertyName ?? node.name) === 'remote') bind(node.name)
  })
}

function collectTools(file: ts.SourceFile, names: Map<string, string>): void {
  walk(file, node => {
    // tool-playbooks registers synchronous tools via instant(name, ...).
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'instant') {
      const name = node.arguments.at(0)
      if (!name || !ts.isStringLiteralLike(name)) throw new Error(`${location(node)} 工具名须为字面量`)
      names.set(name.text, location(node))
    }
    if (ts.isPropertyAssignment(node) && literal(node.name) === 'name' && ts.isStringLiteralLike(node.initializer)
      && node.parent.properties.some(p => p.name && literal(p.name) === 'hua')) {
      names.set(node.initializer.text, location(node))
    }
  })
}

function inventory(root: string) {
  const methods = new Map<string, string>()
  const tools = new Map<string, string>()
  const files = ts.sys.readDirectory(resolve(root, 'hua/packages'), EXTENSIONS, ['**/*.d.ts'],
    ['client/*/src/**/*', 'agent/tool-*/src/**/*', 'agent/agent-kit/src/**/*'])
  // Keep CanvasEdit distinct from string without resolving the entire workspace.
  const canvasTypes = resolve(root, 'hua/packages/canvas/canvas-yjs/src/types.ts')
  files.push(canvasTypes)
  const program = ts.createProgram(files, {
    paths: { '@hua/canvas-yjs/types': [canvasTypes] },
    noResolve: true, noLib: true, types: [], allowJs: true, jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext,
  })
  const checker = program.getTypeChecker()
  for (const file of program.getSourceFiles()) {
    if (file.fileName.includes('/packages/agent/')) collectTools(file, tools)
    else if (file.fileName.includes('/client/') && file.text.includes('remote')) collectMethods(file, checker, methods)
  }
  return { methods, tools, baseTools: baseTools(root) }
}

/** Names of the tools that ship with the harness, such as read, edit and bash. */
function baseTools(root: string): Set<string> {
  const files = ts.sys.readDirectory(resolve(root, 'packages'), ['.ts'], ['**/*.d.ts'], [
    '*/tool-*/src/**/*', 'boot/plugin-manager/src/tools.ts',
  ])
  const names = new Set<string>()
  for (const file of files) {
    for (const [, name] of readFileSync(file, 'utf8').matchAll(/\bname: '(\w+)'/gu)) {
      if (name) names.add(name)
    }
  }
  return names
}

function rows(markdown: string) {
  const methods = new Map<string, string[]>()
  const tools = new Map<string, string[]>()
  for (const line of markdown.split(/\r?\n/u)) {
    const [, name, data] = /^\|\s*`([\w.]+)`\s*\|(.+)\|\s*$/u.exec(line) ?? []
    if (!name || !data) continue
    const table = name.includes('.') ? methods : tools
    if (table.has(name)) throw new Error(`${REGISTRY} 重复登记 ${name}`)
    table.set(name, data.split('|').map(value => value.trim()))
  }
  return { methods, tools }
}

/**
 * Compare current source and registrations with the base branch's outstanding methods.
 * @param root - Checkout containing the client, agent tools and registry.
 * @param baseline - Previous registry text, absent only when introducing the registry.
 * @returns Diagnostics for missing, obsolete or invalid registrations.
 */
export function checkCapabilities(root: string, baseline: string | undefined): string[] {
  const source = inventory(root)
  const registry = rows(readFileSync(resolve(root, REGISTRY), 'utf8'))
  const previous = baseline === undefined ? undefined : rows(baseline).methods
  const errors: string[] = []
  for (const kind of ['methods', 'tools'] as const) {
    for (const [name, at] of source[kind]) {
      if (!registry[kind].has(name)) errors.push(`${at} 未登记 ${name}`)
    }
    for (const name of registry[kind].keys()) {
      if (!source[kind].has(name)) errors.push(`源码已无 ${name}，请移除登记`)
    }
  }
  for (const [name, fields] of registry.methods) {
    const [status, entry, reason] = fields
    if (fields.length !== 3 || !entry || !reason || reason === '—') {
      errors.push(`${name} 请写明工具及覆盖依据或例外理由`)
      continue
    }
    switch (status) {
      case '已有工具':
      case '底座工具':
        for (const item of entry.split('、')) {
          const tool = /^`(\w+)`$/u.exec(item)?.[1]
          if (!tool || !(status === '底座工具' ? source.baseTools : source.tools).has(tool)) errors.push(`${name} 缺少有效工具 ${item}`)
        }
        break
      case '缺工具':
        if (previous && previous.get(name)?.[0] !== '缺工具') errors.push(`${name} 不得新增或恢复缺口`)
        break
      case '本人操作':
      case '纯显示状态':
        if (entry !== '—') errors.push(`${name} 例外的工具栏应为 —`)
        break
      default:
        errors.push(`${name} 未知分类 ${status}`)
    }
  }
  for (const [name, fields] of registry.tools) {
    if (fields.length !== 4 || fields.some(field => !field)) errors.push(`${name} 请登记领域、原子性、目标和产出`)
  }
  return errors
}

function baseRegistry(): string | undefined {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
  // The PR workflow checks out GitHub's merge commit with full history.
  const base = process.env.GITHUB_EVENT_NAME === 'pull_request' ? 'HEAD^1' : git('merge-base', 'origin/main', 'HEAD')
  // On the initial branch the first committed inventory still guards unstaged edits.
  for (const ref of [base, 'HEAD']) {
    if (git('ls-tree', '--name-only', ref, '--', REGISTRY)) return git('show', `${ref}:${REGISTRY}`)
  }
  return undefined
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = checkCapabilities(ROOT, baseRegistry())
  if (errors.length) {
    console.error(`${REGISTRY}\n${errors.join('\n')}`)
    process.exitCode = 1
  } else {
    console.log('verify-agent-capabilities: ok')
  }
}
