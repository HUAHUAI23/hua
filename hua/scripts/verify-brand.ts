import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { findRendererViolations } from './renderer-brand.ts'
import { brand } from '../../apps/desktop/src/brand.ts'

/** A source location containing a forbidden brand reference. */
export interface BrandViolation {
  readonly file: string
  readonly line: number
  readonly text: string
}

const root = resolve(import.meta.dirname, '../..')
const mitNotice = 'Based on DeepSeek Harness under the MIT License. Copyright (c) 2026 DeepSeek.'
const forbidden = /deepseek/iu
const internalPackage = /@deepseek-ai(?:\/[a-z0-9._/-]+|(?=['"]\s*,\s*['"](?:dsh|node-addon)-))/giu

function collect(directory: string, extensions: ReadonlySet<string>): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return collect(path, extensions)
    const extension = entry.name.slice(entry.name.lastIndexOf('.'))
    return extensions.has(extension) ? [path] : []
  })
}

/**
 * Scan the desktop UI, packaged shell metadata, and selected brand assets.
 * @param sourceRoot - Repository root to scan.
 * @returns product-visible upstream brand references outside the declared MIT notice.
 */
export function findBrandViolations(
  sourceRoot = root,
): BrandViolation[] {
  const files = [
    ...collect(join(sourceRoot, 'apps/desktop/src'), new Set(['.ts', '.tsx', '.js', '.mjs', '.html', '.css', '.svg'])),
    ...collect(join(sourceRoot, 'apps/desktop/renderer'), new Set(['.js', '.html', '.css', '.svg'])),
    ...collect(join(sourceRoot, 'apps/desktop/installer'), new Set(['.json', '.h', '.cpp', '.nsh'])),
    ...collect(join(sourceRoot, 'hua/packages/client/ui-brand/src'), new Set(['.ts', '.tsx', '.svg'])),
    ...collect(join(sourceRoot, 'apps/web/src'), new Set(['.ts', '.tsx', '.js', '.mjs', '.html', '.css', '.svg'])),
    ...collect(join(sourceRoot, 'apps/web/public'), new Set(['.json', '.webmanifest', '.svg'])),
    join(sourceRoot, 'apps/web/index.html'),
    join(sourceRoot, 'apps/web/vite.config.ts'),
    join(sourceRoot, 'scripts/client-build-environment.ts'),
    ...collect(join(sourceRoot, 'hua/brand/assets'), new Set(['.svg'])),
    join(sourceRoot, 'apps/desktop/scripts/electron-builder-config.mjs'),
    join(sourceRoot, 'apps/desktop/package.json'),
    join(sourceRoot, 'hua/brand/brand.json'),
  ]
  return files.flatMap(file => {
    const path = relative(sourceRoot, file)
    const source = readFileSync(file, 'utf8')
    const text = path === join('hua', 'brand', 'brand.json')
      ? source.replace(`"licenseNotice": "${mitNotice}"`, '') : source
    return text.split('\n').flatMap((line, index) => {
      if (/^\s*(?:\/\/|\/\*|\*)/u.test(line)) return []
      const copy = line.replaceAll(internalPackage, '')
      if (!forbidden.test(copy) && !/\bDSH\b/u.test(copy)) return []
      return [{ file: path, line: index + 1, text: line.trim() }]
    })
  })
}

/** Verify the built client assets before publishing the desktop runtime.
 * @param modules - Node modules directory to ship.
 * @param platform - Target OS when preparing a desktop package.
 */
export function verifyRendererBrand(modules?: string, platform?: NodeJS.Platform): void {
  const violations = findRendererViolations(modules, platform)
  if (violations.length) throw new Error('verify-brand: renderer violations\n'
    + violations.map(v => `${v.file}:${v.line}: ${v.text}`).join('\n'))
}

function verifyBrand(): void {
  verifyRendererBrand()
  const violations = findBrandViolations()
  if (brand.productName !== 'Hua' || brand.protocol !== 'hua' || brand.appId !== 'ai.hua.desktop'
    || typeof brand.updatesEnabled !== 'boolean' || brand.byokOnly !== true
    || brand.updatePolicyPath !== '/v1/client/latest') {
    console.error('verify-brand: invalid Hua identity or update setting')
    process.exitCode = 1
  }
  if (brand.licenseNotice !== mitNotice) {
    console.error('verify-brand: the declared harness MIT notice must be retained')
    process.exitCode = 1
  }
  for (const asset of Object.values(brand.assets)) {
    if (!readFileSync(join(root, asset)).length) {
      console.error(`verify-brand: empty brand asset ${asset}`)
      process.exitCode = 1
    }
  }
  if (violations.length > 0) {
    for (const violation of violations) console.error(`${violation.file}:${violation.line}: ${violation.text}`)
    process.exitCode = 1
  } else if (process.exitCode !== 1) {
    console.log('verify-brand: Hua product identity, MIT notice, and brand assets are valid')
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) verifyBrand()
