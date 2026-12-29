/**
 * The packaged-app acceptance runs under tsx. Its TypeScript transform wraps every named function in a `__name` helper,
 * so a function that a `.ts` module sends to the page as source text fails there when it declares one, while the same
 * function passes under Playwright's own transform.
 */
import { readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const entry = resolve(root, 'apps/desktop/scripts/smoke-installed-package.mjs')
const PAGE_CALLS = new Set(['evaluate', 'evaluateAll', 'evaluateHandle', 'waitForFunction', 'addInitScript', '$eval', '$$eval'])

/** The entry and every module it reaches through relative imports. */
function reachableModules(start: string): string[] {
  const found = new Set([start])
  for (const file of found) {
    for (const { fileName } of ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles) {
      if (fileName.startsWith('.')) found.add(resolve(dirname(file), fileName))
    }
  }
  return [...found]
}

function isFunction(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)
}

/** Whether the transform attaches a name helper to this node: a declaration, or a value bound to an identifier. */
function receivesName(node: ts.Node): boolean {
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) return true
  if ((ts.isFunctionExpression(node) || ts.isClassExpression(node)) && node.name !== undefined) return true
  if (!isFunction(node) && !ts.isClassExpression(node)) return false
  const parent = node.parent
  if (ts.isVariableDeclaration(parent) || ts.isBindingElement(parent) || ts.isParameter(parent)) return true
  // Assigning to a property keeps the function anonymous.
  return ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(parent.left)
}

function containsNamed(node: ts.Node): boolean {
  return node.forEachChild(child => receivesName(child) || containsNamed(child) || undefined) ?? false
}

/** Line numbers of page calls whose function argument, inline or declared in the same file, declares a named function. */
function offendingCalls(text: string): number[] {
  const source = ts.createSourceFile('module.ts', text, ts.ScriptTarget.Latest, true)
  const declared = new Map<string, ts.Node>()
  const calls: ts.CallExpression[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) declared.set(node.name.text, node)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined
      && isFunction(node.initializer)) declared.set(node.name.text, node.initializer)
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && PAGE_CALLS.has(node.expression.name.text)) calls.push(node)
    node.forEachChild(visit)
  }
  visit(source)
  return calls
    .filter(call => call.arguments.some((argument) => {
      const target = ts.isIdentifier(argument) ? declared.get(argument.text) : argument
      return target !== undefined && isFunction(target) && containsNamed(target)
    }))
    .map(call => source.getLineAndCharacterOfPosition(call.getStart()).line + 1)
}

describe('desktop acceptance page functions', () => {
  it('resolves names in the installed-package entry before running platform checks', () => {
    const program = ts.createProgram([entry], {
      allowJs: true, checkJs: true, noResolve: true, skipLibCheck: true, types: [], target: ts.ScriptTarget.ESNext,
    })
    // TS2304 and TS2552 both report an undeclared name, with or without a spelling suggestion.
    const missing = program.getSemanticDiagnostics().filter(d => d.code === 2304 || d.code === 2552)
    expect(missing.map(d => d.messageText)).toEqual([])
  })

  it('reports named functions inside a function sent to the page', () => {
    expect(offendingCalls('page.evaluate(() => { const check = () => {}; check() })')).toEqual([1])
    expect(offendingCalls('page.waitForFunction(() => { function check() {} return check })')).toEqual([1])
    expect(offendingCalls('const read = () => { let done; done = () => {}; return done }\npage.evaluate(read)')).toEqual([2])
    expect(offendingCalls('page.evaluate(() => [1].map(value => value)); page.evaluate(imported)')).toEqual([])
    expect(offendingCalls('app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => 0 })')).toEqual([])
  })

  it('has none in the TypeScript modules the acceptance loads', () => {
    const modules = reachableModules(entry).filter(file => file.endsWith('.ts'))
    expect(modules.map(file => relative(root, file).replaceAll('\\', '/'))).toEqual(expect.arrayContaining([
      'hua/e2e/fixtures.ts', 'hua/e2e/helpers/media.ts',
    ]))
    const offenders = modules.flatMap(file => offendingCalls(readFileSync(file, 'utf8'))
      .map(line => `${relative(root, file)}:${String(line)} (move the page function into a .mjs module)`))
    expect(offenders).toEqual([])
  })
})
