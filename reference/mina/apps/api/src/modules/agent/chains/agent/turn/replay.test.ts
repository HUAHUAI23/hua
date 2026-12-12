import { describe, expect, test } from 'bun:test'

import { ActionStreamSplitter, parseActionReply, parseActionsOnly, renderEntries } from './protocol'
import { REPLAY_CASES } from './replay-cases'

/** What the person saw while the reply streamed, for a given chunk size. */
const streamed = (raw: string, size: number): string => {
  const splitter = new ActionStreamSplitter()
  return (raw.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? []).map(chunk => splitter.push(chunk)).join('')
}

describe('canary replies replayed through the envelope reader', () => {
  for (const replay of REPLAY_CASES) {
    describe(`${replay.model} ${replay.source}`, () => {
      const read = replay.mode === 'step' ? parseActionReply(replay.raw) : parseActionsOnly(replay.raw)

      test('reads the calls the reply meant', () => {
        expect(read.calls.map(call => call.name)).toEqual(replay.expected.tools)
        expect(Boolean(read.problem)).toBe(replay.expected.problem === true)
        expect(read.repaired === true).toBe(replay.expected.repaired === true)
      })

      test('keeps exactly the text the person should read', () => {
        expect(read.text).toBe(replay.expected.text)
      })

      if (replay.mode === 'step') {
        test('streams the same text, however the reply is cut', () => {
          for (const size of [1, 2, 3, 7, 16, 64, 4096]) expect(streamed(replay.raw, size).trim()).toBe(replay.expected.text)
        })

        test('is recorded as a clean step that reads back the same', () => {
          const calls = read.calls.map((call, index) => ({ id: `call_${index + 1}`, name: call.name, args: call.args }))
          const [message] = renderEntries([{ role: 'assistant', text: replay.raw, calls }])
          const again = parseActionReply(String(message?.content ?? ''))
          expect(again.text).toBe(replay.expected.text)
          expect(again.calls.map(call => call.name)).toEqual(replay.expected.tools)
          expect(again.problem).toBeUndefined()
          expect(again.repaired).toBeUndefined()
        })
      }
    })
  }
})
