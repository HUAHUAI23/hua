/**
 * Reads JSON a model wrote by hand, repairing only mechanical slips (docs/design/agent-plaza/10
 * §1: normalise first). Strict JSON is tried first and returned untouched. Only when that fails
 * is the text walked once, string-aware, to:
 * - drop a trailing comma before a closing bracket;
 * - escape raw line breaks, tabs and other control characters inside strings;
 * - escape a quote inside a string that is plainly text (not followed by `,` `:` `}` `]`);
 * - escape a backslash that starts no valid escape;
 * - close a bracket the writer forgot before its parent closes (`[{"a":{}]` → `[{"a":{}}]`) and
 *   drop a closer that matches nothing;
 * - close the brackets left open at the end, unless the text stops inside a string or right
 *   after a `,`/`:` (a cut-off value is not guessed);
 * - drop zero-width characters, a byte-order mark and a stray backslash between tokens.
 * Nothing inside a string's text is rewritten except escaping, so no value is guessed.
 */
export type LenientJsonResult = { ok: true; value: unknown; repaired: boolean } | { ok: false; error: string }

const CLOSER: Record<string, string> = { '{': '}', '[': ']' }
const OPENER: Record<string, string> = { '}': '{', ']': '[' }
const INVISIBLE = new Set(['​', '‌', '‍', '⁠', '﻿'])
const VALID_ESCAPE = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't', 'u'])

const nextVisible = (text: string, from: number): string | undefined => {
  for (let index = from; index < text.length; index += 1) {
    const char = text[index]!
    if (!/\s/.test(char) && !INVISIBLE.has(char)) return char
  }
  return undefined
}

const controlEscape = (char: string): string => char === '\n' ? '\\n' : char === '\r' ? '\\r' : char === '\t' ? '\\t'
  : `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`

/** The repaired text, or undefined when the text cannot be closed without guessing content. */
export const repairJsonText = (text: string): string | undefined => {
  let out = ''
  const stack: string[] = []
  let inString = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!
    if (inString) {
      if (char === '\\') {
        const next = text[index + 1]
        if (next !== undefined && VALID_ESCAPE.has(next)) { out += char + next; index += 1 } else out += '\\\\'
        continue
      }
      if (char === '"') {
        const after = nextVisible(text, index + 1)
        if (after === undefined || after === ',' || after === ':' || after === '}' || after === ']') { inString = false; out += char }
        else out += '\\"'
        continue
      }
      out += char < ' ' ? controlEscape(char) : char
      continue
    }
    // A backslash between tokens is a line continuation some models write; JSON has none.
    if (INVISIBLE.has(char) || char === '\\') continue
    if (char === '"') { inString = true; out += char; continue }
    if (char === '{' || char === '[') { stack.push(char); out += char; continue }
    if (char === '}' || char === ']') {
      const opener = OPENER[char]!
      if (!stack.includes(opener)) continue
      while (stack.at(-1) !== opener) out += CLOSER[stack.pop()!]
      stack.pop()
      out += char
      continue
    }
    if (char === ',') {
      const after = nextVisible(text, index + 1)
      if (after === '}' || after === ']' || after === undefined) continue
    }
    out += char
  }
  if (inString) return undefined
  if (stack.length) {
    const last = out.trimEnd().at(-1)
    if (last === ',' || last === ':') return undefined
    while (stack.length) out += CLOSER[stack.pop()!]
  }
  return out
}

export const readLenientJson = (source: string): LenientJsonResult => {
  try { return { ok: true, value: JSON.parse(source), repaired: false } }
  catch (strictError) {
    const repaired = repairJsonText(source)
    if (repaired !== undefined && repaired !== source) {
      try { return { ok: true, value: JSON.parse(repaired), repaired: true } } catch { /* report the original error */ }
    }
    return { ok: false, error: strictError instanceof Error ? strictError.message : 'parse error' }
  }
}
