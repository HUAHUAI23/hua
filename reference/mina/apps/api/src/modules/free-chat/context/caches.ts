import type { FreeChatRepository, PresetRevisionRecord } from '../free-chat.repository'
import { ImmutableCache, textBytes } from './immutable-cache'

/** The never-changing inputs of every reply, kept in memory (docs/design/free-chat/05 §3). */
export class FreeChatCaches {
  readonly #presets = new ImmutableCache<PresetRevisionRecord>(32 * 1024 * 1024, value => textBytes(value.systemPrompt + value.name))
  readonly #outputs = new ImmutableCache<string>(32 * 1024 * 1024, textBytes)
  readonly #references = new ImmutableCache<string[]>(16 * 1024 * 1024, blocks => blocks.reduce((total, block) => total + textBytes(block), 0))

  constructor(private readonly repository: FreeChatRepository) {}

  presetRevision(presetId: string, revision: number) {
    return this.#presets.get(`${presetId}:${revision}`, () => this.repository.findPresetRevision(presetId, revision))
  }

  outputRevision(outputId: string, revision: number) {
    return this.#outputs.get(`${outputId}:${revision}`, () => this.repository.findOutputRevision(outputId, revision))
  }

  /** Frozen at creation; a summary that is regenerated before the first message invalidates it. */
  async laneReferences(laneId: string): Promise<string[]> {
    return await this.#references.get(laneId, async () => (await this.repository.listReferences([laneId])).map(reference => reference.content)) ?? []
  }

  forgetLaneReferences(laneId: string): void {
    this.#references.delete(laneId)
  }
}
