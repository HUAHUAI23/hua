/**
 * Verify that Hua Client packages build dialogs and dropdowns from `@hua/ui-kit`: a native
 * `<select>`, a `<dialog>`, or a hand-written `role="dialog"` / `role="alertdialog"` in package
 * source fails unless `dialog-controls-exceptions.json` lists it.
 *
 * Exception counts are exact, so clearing one also requires removing it from the list.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

/** A control that `@hua/ui-kit` replaces. */
export type DialogControlKind = 'select' | 'dialog'

/** One native dropdown or hand-written dialog element in Client source. */
export interface DialogControlUse {
  readonly file: string
  readonly line: number
  readonly kind: DialogControlKind
}

/** Permitted element counts by repository-relative file. */
export type DialogControlExceptions = Readonly<Record<string, Readonly<Partial<Record<DialogControlKind, number>>>>>

const ROOT = resolve(import.meta.dirname, '../..')
const CLIENT_PACKAGES = 'hua/packages/client'
const EXCEPTIONS_FILE = 'hua/scripts/dialog-controls-exceptions.json'
const DIALOG_ROLES: ReadonlySet<string> = new Set(['dialog', 'alertdialog'])
const KINDS: readonly DialogControlKind[] = ['select', 'dialog']

/**
 * Collect native dropdowns and hand-written dialogs from one source file.
 *
 * @param file Path reported with each use.
 * @param text TSX source.
 * @returns Uses in source order; an element that is both `<dialog>` and carries a dialog role counts once.
 */
export function collectDialogControls(file: string, text: string): DialogControlUse[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const uses: DialogControlUse[] = []
  const add = (node: ts.Node, kind: DialogControlKind): void => {
    uses.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, kind })
  }
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source)
      if (tag === 'select') add(node, 'select')
      else if (tag === 'dialog' || node.attributes.properties.some(hasDialogRole)) add(node, 'dialog')
    } else if (ts.isPropertyAssignment(node) && propertyName(node.name) === 'role' && mentionsDialogRole(node.initializer)) {
      add(node, 'dialog')
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return uses
}

/**
 * Collect every native dropdown and hand-written dialog in Hua Client package source.
 *
 * @param root Repository root.
 * @returns Uses sorted by file.
 */
export function collectClientDialogControls(root: string = ROOT): DialogControlUse[] {
  const packagesRoot = join(root, CLIENT_PACKAGES)
  return readdirSync(packagesRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(entry => listSources(join(packagesRoot, entry.name, 'src')))
    .sort()
    .flatMap(path => collectDialogControls(relative(root, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')))
}

/**
 * Compare collected uses with the exception list.
 *
 * @param uses Uses found in source.
 * @param exceptions Permitted counts.
 * @returns One message per mismatch; empty when source and list agree.
 */
export function checkDialogControls(
  uses: readonly DialogControlUse[],
  exceptions: DialogControlExceptions,
): string[] {
  const files = [...new Set([...uses.map(use => use.file), ...Object.keys(exceptions)])].sort()
  return files.flatMap(file => KINDS.flatMap((kind) => {
    const found = uses.filter(use => use.file === file && use.kind === kind)
    const allowed = exceptions[file]?.[kind] ?? 0
    if (found.length === allowed) return []
    const label = kind === 'select' ? 'native <select>' : 'hand-written dialog'
    if (found.length > allowed) {
      const lines = found.map(use => use.line).join(', ')
      return [`${file}:${lines}: ${found.length} ${label}, ${allowed} allowed; use ${kind === 'select' ? 'Select' : 'Dialog'} from @hua/ui-kit/client`]
    }
    return [`${file}: ${EXCEPTIONS_FILE} allows ${allowed} ${label} but source has ${found.length}; lower the count or remove the entry`]
  }))
}

/**
 * Read the exception list.
 *
 * @param root Repository root.
 * @returns Permitted counts by file.
 */
export function readDialogControlExceptions(root: string = ROOT): DialogControlExceptions {
  return JSON.parse(readFileSync(join(root, EXCEPTIONS_FILE), 'utf8')) as DialogControlExceptions
}

function listSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile() && /\.[jt]sx?$/.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name))
}

function propertyName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined
}

function hasDialogRole(attribute: ts.JsxAttributeLike): boolean {
  return ts.isJsxAttribute(attribute)
    && ts.isIdentifier(attribute.name)
    && attribute.name.text === 'role'
    && attribute.initializer !== undefined
    && mentionsDialogRole(attribute.initializer)
}

function mentionsDialogRole(node: ts.Node): boolean {
  if (ts.isStringLiteralLike(node)) return DIALOG_ROLES.has(node.text)
  return ts.forEachChild(node, child => mentionsDialogRole(child) || undefined) ?? false
}

function main(): void {
  const uses = collectClientDialogControls()
  const problems = checkDialogControls(uses, readDialogControlExceptions())
  if (problems.length > 0) {
    console.error(`verify-dialog-controls: ${problems.length} problem(s)\n${problems.map(line => `  ${line}`).join('\n')}`)
    process.exitCode = 1
    return
  }
  console.log(`verify-dialog-controls: ok (${uses.length} listed exceptions remain)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
