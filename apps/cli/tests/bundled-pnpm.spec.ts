import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { bundledPnpm } from '../src/bundled-pnpm.ts'

function emptyDirectory() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bundled-pnpm-'))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  return dir
}

it('runs the installation pnpm when PATH has none', () => {
  const invocation = bundledPnpm(['', emptyDirectory()].join(delimiter))
  expect(invocation).toMatchObject({ command: process.execPath, env: {} })
  expect(execFileSync(invocation!.command, [...invocation!.args, '--version'], { encoding: 'utf8' })).toMatch(/^\d+\.\d+\.\d+\s*$/)
})

it('leaves the choice to PATH when it has pnpm', () => {
  const dir = emptyDirectory()
  writeFileSync(join(dir, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'), '')
  expect(bundledPnpm(dir)).toBeUndefined()
})

it('returns nothing when the installation ships no pnpm', () => {
  expect(bundledPnpm(emptyDirectory(), () => { throw new Error('ERR_MODULE_NOT_FOUND') })).toBeUndefined()
})
