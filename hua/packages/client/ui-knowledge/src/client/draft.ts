/** 正在编辑的一份资料：自动保存、接收外部改动，两边同时修改时等待用户选择。 */
import type { KnowledgeSaved, KnowledgeText, KnowledgeVersion } from '@hua/knowledge/types'
import { toEditor, toFile } from './text.ts'

/** 停止输入后自动保存的间隔。 */
export const SAVE_DELAY_MS = 600

/** 当前资料的显示状态。 */
export interface DraftState {
  readonly path: string | undefined
  /** missing 表示没有未保存内容的资料已在别处删除。 */
  readonly phase: 'idle' | 'loading' | 'ready' | 'failed' | 'missing'
  readonly value: string
  readonly save: 'saved' | 'dirty' | 'saving' | 'failed'
  /** 磁盘上与本地修改冲突的内容，null 表示已删除。 */
  readonly conflict?: { readonly current: KnowledgeText | null }
  readonly error?: unknown
}

/** 一个工作区内的读写操作。 */
export interface DraftFiles {
  readonly read: (path: string) => Promise<KnowledgeText>
  readonly write: (path: string, text: string, version: KnowledgeVersion | null) => Promise<KnowledgeSaved>
  readonly createCopy: (path: string, text: string) => Promise<string>
  /** 判断读取失败是否因为文件已不存在。 */
  readonly isMissing: (error: unknown) => boolean
}

const idle: DraftState = { path: undefined, phase: 'idle', value: '', save: 'saved' }

/** 保存请求依次执行。每次写入都带上所依据的版本，由 Host 判断冲突。 */
export class Draft {
  private state = idle
  private base: KnowledgeText | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private saving: Promise<boolean> | undefined
  private turn = 0
  /** 已开始的读取和保存次数，用于识别过期的读取结果。 */
  private reads = 0
  private saves = 0
  /** 已采用的读取结果的序号。 */
  private applied = 0
  /** 首次读取期间收到的变化通知数。 */
  private missed = 0
  private readonly listeners = new Set<() => void>()

  constructor(private readonly files: DraftFiles) {}

  readonly getSnapshot = (): DraftState => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private set(patch: Partial<DraftState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  private settle(): void {
    const { conflict: _conflict, error: _error, ...rest } = this.state
    this.state = rest
  }

  private raw(): string {
    return this.base ? toFile(this.base.text, this.state.value) : this.state.value
  }

  private adopt(current: KnowledgeText): void {
    this.base = current
    this.settle()
    this.set({ phase: 'ready', value: toEditor(current.text), save: 'saved' })
  }

  /**
   * 打开一份资料。调用前须先用 flush 保存或用 discard 放弃当前修改。
   * @param path - 资料路径，省略时关闭编辑区。
   */
  async open(path?: string): Promise<void> {
    const turn = ++this.turn
    clearTimeout(this.timer)
    this.base = undefined
    const { missed } = this
    this.state = idle
    if (path === undefined) {
      this.set({})
      return
    }
    this.set({ path, phase: 'loading' })
    try {
      const current = await this.files.read(path)
      if (turn === this.turn) this.adopt(current)
    } catch (error) {
      if (turn === this.turn) this.set(this.files.isMissing(error) ? { phase: 'missing' } : { phase: 'failed', error })
    }
    if (turn === this.turn && missed !== this.missed) await this.refresh()
  }

  /** @param value - 输入框中的全文。 */
  edit(value: string): void {
    if (this.state.phase !== 'ready' || value === this.state.value) return
    this.set({ value, save: 'dirty' })
    this.schedule()
  }

  private schedule(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.flush() }, SAVE_DELAY_MS)
  }

  /** @returns 没有未保存的内容时为 true。冲突未处理或写入失败时为 false，内容仍保留在编辑区。 */
  async flush(): Promise<boolean> {
    clearTimeout(this.timer)
    const { turn } = this
    for (;;) {
      if (this.saving) await this.saving
      if (turn !== this.turn) return true
      if (this.state.save === 'saved') return true
      if (this.state.conflict) return false
      if (!await this.start(this.base?.version ?? null)) return false
    }
  }

  private start(version: KnowledgeVersion | null): Promise<boolean> {
    if (this.saving) return this.saving
    const task = this.persist(version).finally(() => { this.saving = undefined })
    this.saving = task
    return task
  }

  private async persist(version: KnowledgeVersion | null): Promise<boolean> {
    const { path, value } = this.state
    const { turn } = this
    if (path === undefined) return true
    this.saves++
    const text = this.raw()
    this.set({ save: 'saving' })
    try {
      const result = await this.files.write(path, text, version)
      if (turn !== this.turn) return true
      if (result.status === 'saved') this.base = { text, version: result.version }
      else if (result.current?.text === text) this.base = result.current
      else {
        this.set({ save: 'dirty', conflict: { current: result.current } })
        return false
      }
      this.settle()
      this.set({ save: this.state.value === value ? 'saved' : 'dirty' })
      return true
    } catch (error) {
      if (turn === this.turn) this.set({ save: 'failed', error })
      return false
    }
  }

  /** 收到变化通知后核对磁盘内容。没有本地修改时直接更新。 */
  async refresh(): Promise<void> {
    const { turn } = this
    for (;;) {
      while (this.saving) await this.saving
      const { path, phase } = this.state
      if (turn !== this.turn || path === undefined) return
      if (phase === 'loading') {
        this.missed++
        return
      }
      const read = ++this.reads
      const { saves } = this
      let current: KnowledgeText | null = null
      let failure: { readonly error: unknown } | undefined
      try {
        current = await this.files.read(path)
      } catch (error) {
        if (!this.files.isMissing(error)) failure = { error }
      }
      // 更晚开始的读取已先返回，本次结果可能更旧。
      if (turn !== this.turn || read < this.applied) return
      // 读取期间保存过或改过名，无法判断先后，重新读取。
      if (saves !== this.saves || path !== this.state.path) continue
      this.applied = read
      if (!failure) this.receive(current)
      else if (this.state.save === 'saved') this.set({ phase: 'failed', error: failure.error })
      return
    }
  }

  private receive(current: KnowledgeText | null): void {
    if (this.state.phase !== 'ready') {
      if (current) this.adopt(current)
      else this.set({ phase: 'missing' })
      return
    }
    if (current === null) {
      if (this.state.save === 'saved') this.set({ phase: 'missing' })
      else this.set({ conflict: { current } })
    } else if (current.text === this.base?.text) {
      this.base = current
      if (this.state.conflict) {
        this.settle()
        this.set({})
        this.schedule()
      }
    } else if (this.state.save === 'saved' || current.text === this.raw()) this.adopt(current)
    else this.set({ conflict: { current } })
  }

  /**
   * 处理冲突。
   * @param choice - mine 写入本地修改，theirs 使用磁盘内容，both 将本地修改另存一份。
   * @param copyPath - 另存时建议的路径。
   * @returns 另存后的路径。
   */
  async resolve(choice: 'mine' | 'theirs' | 'both', copyPath = ''): Promise<string | undefined> {
    const { conflict } = this.state
    if (!conflict) return undefined
    if (choice === 'mine') {
      this.settle()
      await this.start(conflict.current?.version ?? null)
      return undefined
    }
    let copy: string | undefined
    if (choice === 'both') {
      const { turn } = this
      copy = await this.files.createCopy(copyPath, this.raw())
      if (turn !== this.turn) return copy
    }
    // 另存期间磁盘内容可能又有变化，采用最新的一份。冲突已消失时，磁盘内容就是编辑所依据的正文。
    const { current } = this.state.conflict ?? { current: this.base ?? null }
    if (current) this.adopt(current)
    else await this.open()
    return copy
  }

  /** @param path - 资料随重命名或移动得到的新路径。 */
  rename(path: string): void {
    if (this.state.path === undefined) return
    // 变化通知可能先于移动结果到达，此时旧路径已被判断为不存在。
    if (this.state.phase === 'ready') this.set({ path })
    else void this.open(path)
  }

  /** 页面关闭时停止计时，未保存的内容立即写入。 */
  dispose(): void {
    void this.flush()
  }
}
