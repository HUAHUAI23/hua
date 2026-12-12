import { describe, expect, test } from 'bun:test'
import { PresetAutosave, type PresetDraft } from './preset-autosave'

const initial = { name: 'Writer', summary: '', systemPrompt: 'Original' }
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('prompt autosave', () => {
  test('debounces a typing burst and does not write unchanged values', async () => {
    const writes: PresetDraft[] = []
    const saver = new PresetAutosave(initial, async value => { writes.push(value) }, 15)
    saver.edit({ systemPrompt: 'one' }); saver.edit({ systemPrompt: 'two' }); saver.edit({ systemPrompt: 'final' })
    await sleep(40)
    expect(writes.map(value => value.systemPrompt)).toEqual(['final'])
    expect(saver.getSnapshot().status).toBe('saved')
    saver.edit({ systemPrompt: 'final' })
    await saver.flush()
    expect(writes).toHaveLength(1)
  })

  test('serializes slow writes and retains the latest input while a request completes', async () => {
    const first = deferred()
    const writes: string[] = []
    const saver = new PresetAutosave(initial, async value => {
      writes.push(value.systemPrompt)
      if (writes.length === 1) await first.promise
    })
    saver.edit({ systemPrompt: 'first' })
    const pending = saver.flush()
    await Promise.resolve()
    saver.edit({ systemPrompt: 'second' }); saver.edit({ systemPrompt: 'latest' })
    expect(writes).toEqual(['first'])
    first.resolve()
    expect(await pending).toBe(true)
    expect(writes).toEqual(['first', 'latest'])
    expect(saver.getSnapshot().value.systemPrompt).toBe('latest')
    expect(saver.getSnapshot().status).toBe('saved')
    expect(saver.getSnapshot().dirty).toBe(false)
  })

  test('a revert during an in-flight write is persisted after that write', async () => {
    const first = deferred()
    const writes: string[] = []
    const saver = new PresetAutosave(initial, async value => { writes.push(value.systemPrompt); if (writes.length === 1) await first.promise })
    saver.edit({ systemPrompt: 'temporary' })
    const pending = saver.flush()
    await Promise.resolve()
    saver.edit({ systemPrompt: initial.systemPrompt })
    first.resolve(); await pending
    expect(writes).toEqual(['temporary', 'Original'])
  })

  test('failure preserves the draft and explicit retry writes it', async () => {
    let fail = true
    const saver = new PresetAutosave(initial, async () => { if (fail) throw new Error('Offline') })
    saver.edit({ systemPrompt: 'Keep this' })
    expect(await saver.flush()).toBe(false)
    expect(saver.getSnapshot().value.systemPrompt).toBe('Keep this')
    expect(saver.getSnapshot().status).toBe('error')
    expect(saver.getSnapshot().dirty).toBe(true)
    fail = false
    expect(await saver.flush()).toBe(true)
    expect(saver.getSnapshot().status).toBe('saved')
  })

  test('an empty name pauses saving until corrected', async () => {
    const writes: PresetDraft[] = []
    const saver = new PresetAutosave(initial, async value => { writes.push(value) })
    saver.edit({ name: ' ', systemPrompt: 'Keep the body' })
    expect(await saver.flush()).toBe(false)
    expect(writes).toHaveLength(0)
    saver.edit({ name: 'New name' }); await saver.flush()
    expect(writes[0]?.systemPrompt).toBe('Keep the body')
  })

  test('continuous typing is bounded by a maximum wait', async () => {
    const writes: PresetDraft[] = []
    const saver = new PresetAutosave(initial, async value => { writes.push(value) }, 100, 35)
    saver.edit({ summary: 'a' }); await sleep(15)
    saver.edit({ summary: 'ab' }); await sleep(15)
    saver.edit({ summary: 'abc' }); await sleep(20)
    expect(writes).toHaveLength(1)
    expect(writes[0]?.summary).toBe('abc')
    saver.cancelTimer()
  })
})
