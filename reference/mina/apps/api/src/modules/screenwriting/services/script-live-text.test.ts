import { expect, test } from 'bun:test'
import { ScriptLiveTextSchema, type ScriptLiveText, type ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import { InMemoryScriptEventBus } from '../screenwriting-event-bus'
import { ScriptEventStream } from '../script-event-stream'
import { projectScriptEvent } from '../process-visibility'
import { ScriptLiveTextAssembler, ScriptLiveTextPublisher } from './script-live-text'

const ref = { scriptId: 'script', stepRunId: 'step_run', callId: 'target_1', documentId: 'doc_1', episodeNumber: 2 }
const texts = (events: readonly ScriptRunEvent[]) => events.map(event => ScriptLiveTextSchema.parse(event.payload))
/** What a client that applies packets in order ends up showing. */
const read = (packets: readonly ScriptLiveText[]) => packets.reduce((text, packet) =>
  packet.offset === 0 ? packet.text : packet.offset === text.length ? text + packet.text : text, '')

test('a growing text is published as additions, with the whole text first, periodically, and nothing for an empty call', () => {
  let now = 1000
  const bus = new InMemoryScriptEventBus(), published: ScriptRunEvent[] = []
  bus.subscribe('script', event => published.push(event))
  const publisher = new ScriptLiveTextPublisher(bus, () => now)
  publisher.open(ref).close()
  expect(published).toHaveLength(0)

  const writer = publisher.open(ref)
  writer.push('第一场')
  // Paced: text arriving within the interval waits for the next packet.
  now += 50; writer.push('，清晨')
  now += 200; writer.push('。小王子')
  now += 6000; writer.push('浇花。')
  writer.close(); writer.close(); writer.push('ignored')
  const packets = texts(published)
  expect(packets.map(packet => [packet.offset, packet.text, packet.done ?? false])).toEqual([
    [0, '第一场', false], [3, '，清晨。小王子', false], [0, '第一场，清晨。小王子浇花。', false], [13, '', true]])
  expect(packets.every(packet => packet.stepRunId === 'step_run' && packet.modelCallId === 'target_1' && packet.documentId === 'doc_1' && packet.episodeNumber === 2)).toBe(true)
  expect(published.every(event => event.type === 'stream.progress' && event.scriptId === 'script')).toBe(true)
})

test('each socket is sent every character once, wherever it joined and whatever was repeated or lost on the way', () => {
  const event = (payload: Omit<ScriptLiveText, 'phase' | 'stepRunId' | 'modelCallId' | 'documentId'>): ScriptRunEvent => ({ id: 'script_text_target_1', scriptId: 'script',
    sequence: 0, type: 'stream.progress', createdAt: new Date(0).toISOString(),
    payload: { phase: 'model_text', stepRunId: 'step_run', modelCallId: 'target_1', documentId: 'doc_1', ...payload } })
  const socket = new ScriptLiveTextAssembler(), sent: ScriptLiveText[] = []
  const flush = () => sent.push(...texts(socket.take()))

  // Joined mid-call: additions mean nothing until a whole text arrives.
  socket.accept(event({ offset: 6, text: '小王子' }))
  expect(socket.pending).toBe(false)
  socket.accept(event({ offset: 0, text: '第一场，清晨。小王子' }))
  socket.accept(event({ offset: 10, text: '浇花' }))
  flush()
  expect(sent).toHaveLength(1)
  // A repeated whole text and an overlapping addition bring only what is new.
  socket.accept(event({ offset: 0, text: '第一场，清晨。小王子浇花' }))
  expect(socket.pending).toBe(false)
  socket.accept(event({ offset: 10, text: '浇花。玫瑰' }))
  flush()
  // A lost packet leaves a gap; the text resumes with the next whole text, never with a hole.
  socket.accept(event({ offset: 40, text: '……' }))
  expect(socket.pending).toBe(false)
  socket.accept(event({ offset: 0, text: '第一场，清晨。小王子浇花。玫瑰动了一下。', done: true }))
  flush()
  expect(read(sent)).toBe('第一场，清晨。小王子浇花。玫瑰动了一下。')
  expect(sent.map(packet => packet.offset)).toEqual([0, 12, 15])
  expect(sent.reduce((total, packet) => total + packet.text.length, 0)).toBe(read(sent).length)
  expect(sent.at(-1)?.done).toBe(true)

  // The call starts over (a retry writes a different text): the client is told to start over too.
  socket.accept(event({ offset: 0, text: '第一场' }))
  flush()
  socket.accept(event({ offset: 0, text: '序幕' }))
  flush()
  expect(sent.slice(-2).map(packet => [packet.offset, packet.text])).toEqual([[0, '第一场'], [0, '序幕']])
})

test('the event stream delivers live text beside durable events without moving the replay cursor', async () => {
  const bus = new InMemoryScriptEventBus(), sent: ScriptRunEvent[] = []
  let now = 0
  const stream = new ScriptEventStream({ sinceSequence: 7, read: async () => [], project: async event => projectScriptEvent(event, false),
    ready: async () => true, send: event => sent.push(event), fail: error => { throw error } })
  const unsubscribe = bus.subscribe('script', event => event.type === 'stream.progress' ? stream.observe(event) : stream.notify(event.sequence))
  await stream.wake()
  const writer = new ScriptLiveTextPublisher(bus, () => now).open(ref)
  writer.push('玫瑰：')
  now += 300; writer.push('“今天的光线还可以。”')
  writer.close()
  await Bun.sleep(120)
  unsubscribe(); await stream.close()
  const packets = texts(sent)
  // The manuscript is the author's own text: it reaches them even where the method's process is hidden.
  expect(read(packets)).toBe('玫瑰：“今天的光线还可以。”')
  expect(packets.at(-1)?.done).toBe(true)
  expect(sent.every(event => event.sequence === 7 && event.payload.detailsVisible === false)).toBe(true)
})
