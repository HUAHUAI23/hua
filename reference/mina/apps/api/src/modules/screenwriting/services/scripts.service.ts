import type {
CreateScriptInput,
Script,ScriptExport,
ScriptOverview,
ScriptStepTraceResponseSchema,
ScriptUsageResponseSchema,
UpdateScriptInput
} from '@mina/contracts/modules/screenwriting'

import { followedScriptStage,scriptDeliveryStage,scriptUpstreamGate } from '@mina/contracts/modules/screenwriting'

import { HttpError } from '../../../lib/http/http-error'
import { resolveScriptPlaybook } from '../capability/playbook-resolution'
import type { ScreenwritingRepository,ScriptRecord } from '../screenwriting.repository'
import type { ScriptStageRunRecord } from '../runtime.repository'

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
export interface ScriptStageRunReader {
  listStageRuns(accountId: string, scriptId: string): Promise<ScriptStageRunRecord[]>
}

export interface ScriptCreationPlaybookProvider {
  resolveForCreate(accountId: string, requestedPlaybookId?: string, locale?: Script['locale']): Promise<string | undefined>
  resolve?(accountId: string, script: ScriptRecord): Promise<ReturnType<typeof resolveScriptPlaybook>>
}

export interface ScriptUsageReader {
  usage(accountId: string, scriptId: string): Promise<ReturnType<typeof ScriptUsageResponseSchema.parse>>
  trace(accountId: string, scriptId: string, stepRunId: string): Promise<ReturnType<typeof ScriptStepTraceResponseSchema.parse>>
}

export class ScriptsService {
  constructor(
    private readonly repository: ScreenwritingRepository,
    private readonly stageRuns?: ScriptStageRunReader,
    private readonly playbooks?: ScriptCreationPlaybookProvider,
    private readonly usageReader?: ScriptUsageReader,
    /** Which models a script may switch to; without it, any model is taken as chosen. */
    private readonly modelPolicy?: { assertSelectable(accountId: string, model: string): Promise<void> },
  ) {}

  list(accountId: string, query: {
    cursor?: string
    limit: number
    search?: string
    status?: Script['status']
  }) {
    return this.repository.listScripts({ accountId, ...query })
  }

  async create(accountId: string, userId: string | undefined, input: CreateScriptInput): Promise<Script> {
    const playbookId = await this.playbooks?.resolveForCreate(accountId, input.playbookId, input.locale)
    return this.repository.createScript({
      accountId,
      ...(userId ? { createdByUserId: userId } : {}),
      id: createId('script'),
      ...(input.initialInput ? { initialInput: input.initialInput } : {}),
      locale: input.locale,
      ...(playbookId ? { playbookId } : {}),
      timestamp: nowIso(),
      title: input.title,
    })
  }

  async get(accountId: string, scriptId: string): Promise<ScriptRecord> {
    const script = await this.repository.findScript(accountId, scriptId)
    if (!script) throw this.notFound()
    return script
  }

  async usage(accountId: string, scriptId: string) {
    await this.get(accountId, scriptId)
    return this.usageReader?.usage(accountId, scriptId) ?? {
      cachedTokens: 0, cacheHitRate: 0, callCount: 0, completionTokens: 0, promptTokens: 0,
    }
  }

  async stepTrace(accountId: string, scriptId: string, stepRunId: string) {
    await this.get(accountId, scriptId)
    return this.usageReader?.trace(accountId, scriptId, stepRunId) ?? { items: [] }
  }

  async update(accountId: string, scriptId: string, input: UpdateScriptInput): Promise<Script> {
    const current = await this.get(accountId, scriptId)
    // On the platform's AI only a model it offers may be chosen.
    if (input.llmModel) await this.modelPolicy?.assertSelectable(accountId, input.llmModel)
    const timestamp = input.initialInput !== undefined ? new Date(Math.max(Date.now(), new Date(current.updatedAt).getTime() + 1)).toISOString() : nowIso()
    const updated = await this.repository.updateScript({
        accountId,
        ...(input.initialInput !== undefined ? { initialInput: input.initialInput, ...(input.expectedUpdatedAt ? { expectedUpdatedAt: input.expectedUpdatedAt } : {}) } : {}),
        ...(input.logline !== undefined ? { logline: input.logline } : {}),
        ...(input.llmModel !== undefined ? { llmModel: input.llmModel } : {}),
        ...(input.creativeNotes !== undefined ? { creativeNotes: input.creativeNotes } : {}),
        scriptId,
        ...(input.status !== undefined ? { status: input.status } : {}),
        timestamp,
        ...(input.title !== undefined ? { title: input.title } : {}),
    })
    if (!updated) {
      if (input.expectedUpdatedAt) throw new HttpError(409, 'SCRIPT_MATERIAL_CHANGED', { fallbackMessage: '创作素材已被更新，请重新读取后再保存。' })
      throw this.notFound()
    }
    return updated
  }

  async delete(accountId: string, scriptId: string): Promise<void> {
    if (!await this.repository.softDeleteScript(accountId, scriptId, nowIso())) throw this.notFound()
  }

  async listEpisodes(accountId: string, scriptId: string) {
    await this.get(accountId, scriptId)
    return this.repository.listEpisodes(accountId, scriptId)
  }

  async updateEpisode(accountId: string, scriptId: string, episodeId: string, input: {
    durationTargetSeconds?: number | null
    synopsis?: string | null
    title?: string
  }) {
    await this.get(accountId, scriptId)
    const episode = await this.repository.findEpisode(accountId, episodeId)
    if (!episode || episode.scriptId !== scriptId) throw this.episodeNotFound()
    const updated = await this.repository.updateEpisode({
      accountId,
      episodeId,
      ...input,
      timestamp: nowIso(),
    })
    if (!updated) throw this.episodeNotFound()
    return updated
  }

  async materializeEpisodes(accountId: string, scriptId: string) {
    const script = await this.get(accountId, scriptId)
    if (!script.totalEpisodes) {
      throw new HttpError(409, 'SCRIPT_TOTAL_EPISODES_REQUIRED', {
        fallbackMessage: 'Answer the Stage 3 episode-count gate before materializing episodes.',
      })
    }
    const existing = await this.repository.listEpisodes(accountId, scriptId)
    const existingNumbers = new Set(existing.map(episode => episode.number))
    if (existingNumbers.size === script.totalEpisodes && Array.from({ length: script.totalEpisodes }, (_, index) => index + 1).every(number => existingNumbers.has(number))) return existing
    await this.repository.createEpisodes({
      accountId,
      episodes: Array.from({ length: script.totalEpisodes }, (_, index) => {
        const number = index + 1
        return {
          id: createId('script_episode'),
          number,
          scriptId,
          title: script.locale === 'zh-Hans' ? `第 ${number} 集` : `Episode ${number}`,
        }
      }).filter(episode => !existingNumbers.has(episode.number)),
      timestamp: nowIso(),
    })
    return this.repository.listEpisodes(accountId, scriptId)
  }

  /** The work's stages, each as its run pinned it once started. */
  private async workflow(accountId: string, script: ScriptRecord, runs?: ScriptStageRunRecord[]) {
    const allRuns = runs ?? await this.stageRuns?.listStageRuns(accountId, script.id) ?? []
    const playbook = this.playbooks?.resolve ? await this.playbooks.resolve(accountId, script) : resolveScriptPlaybook(script.locale)
    const byStage = new Map(allRuns.map(run => [run.stage, run]))
    const currentStages = playbook.stages.map(current => {
      const run = byStage.get(current.stage)
      return { run, definition: run?.playbookSnapshot?.stages.find(stage => stage.stage === current.stage) ?? current }
    })
    const currentIds = new Set(playbook.stages.map(stage => stage.stage))
    const retiredStages = allRuns.filter(run => !currentIds.has(run.stage) && run.playbookSnapshot)
      .map(run => ({ run, definition: run.playbookSnapshot!.stages.find(stage => stage.stage === run.stage) }))
      .filter((item): item is typeof item & { definition: NonNullable<typeof item.definition> } => Boolean(item.definition))
    return [...currentStages, ...retiredStages]
  }

  /** The delivery: the last stage's adopted result, per episode when that stage advances by episode. */
  async export(accountId: string, scriptId: string, from: number, to?: number): Promise<ScriptExport> {
    const script = await this.get(accountId, scriptId)
    const delivery = scriptDeliveryStage(await this.workflow(accountId, script))?.definition
    if (!delivery) throw new HttpError(409, 'SCRIPT_EXPORT_RANGE_INCOMPLETE', { fallbackMessage: 'This work has no stages to deliver.' })
    const adopted = async (docType: string, episodeId?: string) => {
      const document = await this.repository.findDocumentSlot({ accountId, docType, scriptId, ...(episodeId ? { episodeId } : {}) })
      return document && document.finalizedVersion === document.version ? document : undefined
    }
    if (!delivery.episodic) {
      const documents = await Promise.all(delivery.deliverable.map(async section => ({ section, document: await adopted(section.docType) })))
      if (documents.some(item => !item.document)) throw new HttpError(409, 'SCRIPT_DELIVERY_NOT_FINALIZED', {
        fallbackMessage: `Adopt “${delivery.title}” before exporting.`, params: { stage: delivery.title } })
      const items = documents.map(({ section, document }) => ({ documentId: document!.id, documentVersion: document!.version, title: section.title, content: document!.content }))
      return { kind: 'document', scriptId, title: script.title, documents: items,
        content: items.length === 1 ? items[0]!.content : items.map(item => `# ${item.title}\n\n${item.content}`).join('\n\n---\n\n') }
    }
    const episodes = await this.repository.listEpisodes(accountId, scriptId)
    const end = to ?? episodes.at(-1)?.number ?? from
    const selected = episodes.filter((episode) => episode.number >= from && episode.number <= end)
    if (selected.length !== end - from + 1 || selected[0]?.number !== from || selected.at(-1)?.number !== end) {
      throw new HttpError(409, 'SCRIPT_EXPORT_RANGE_INCOMPLETE', {
        fallbackMessage: 'The requested episode range is incomplete.',
      })
    }
    const exported = await Promise.all(selected.map(async (episode) => {
      const documents = await Promise.all(delivery.deliverable.map(section => adopted(section.docType, episode.id)))
      if (documents.some(document => !document)) {
        throw new HttpError(409, 'SCRIPT_EPISODE_NOT_FINALIZED', {
          fallbackMessage: `Episode ${episode.number} has no adopted “${delivery.title}”.`,
          params: { episode: episode.number },
        })
      }
      // The first result is the episode's primary manuscript; further results follow it.
      const [primary] = documents as NonNullable<typeof documents[number]>[]
      return {
        content: documents.map(document => document!.content).join('\n\n'),
        episodeId: episode.id,
        documentId: primary!.id,
        documentVersion: primary!.version,
        number: episode.number,
        ...(episode.synopsis ? { synopsis: episode.synopsis } : {}),
        title: episode.title,
      }
    }))
    return {
      kind: 'episodes',
      content: exported.map(episode => `# 第${episode.number}集 · ${episode.title}\n\n${episode.content}`).join('\n\n---\n\n'),
      episodes: exported,
      from,
      scriptId,
      title: script.title,
      to: end,
    }
  }

  async overview(accountId: string, scriptId: string): Promise<ScriptOverview> {
    const [script, episodes, documents, runs] = await Promise.all([
      this.get(accountId, scriptId),
      this.repository.listEpisodes(accountId, scriptId),
      this.repository.listDocumentListItems({ accountId, scriptId }),
      this.stageRuns?.listStageRuns(accountId, scriptId) ?? Promise.resolve([]),
    ])
    const workflow = await this.workflow(accountId, script, runs)
    const workflowStages = workflow.map(({ definition }) => definition)
    const stages = workflow.map(({ run, definition }) => ({
      stage: definition.stage,
      docTypes: [...new Set(definition.deliverable.map(section => section.docType))],
      ...(definition.episodic ? { batchSize: definition.episodic.batchSize } : {}),
      ...(definition.preset ? { preset: definition.preset } : {}),
      title: definition.title,
      status: run?.status ?? 'idle',
      step: run?.step ?? 1,
      steps: definition.steps.map((step) => ({ no: step.no, id: step.id, title: step.title, outputDocTypes: step.writes.map(write => write.docType),
        outputDocumentIds: documents.filter(document => step.writes.some(write => write.docType === document.docType && (document.docType !== 'step_result' || document.ownerStage === definition.stage && document.ownerStepId === step.id))).map(document => document.id) })),
      totalSteps: definition.steps.length,
      ...(run?.cursorFrom ? { cursorFrom: run.cursorFrom } : {}),
      ...(run?.cursorTo ? { cursorTo: run.cursorTo } : {}),
      ...(run?.pendingStepRunId ? { pendingStepRunId: run.pendingStepRunId } : {}),
      ...(run?.autoContinue ? { autoContinue: true } : {}),
      ...(run?.autoWrite ? { autoWrite: (({ owner: _owner, ...state }) => state)(run.autoWrite) } : {}),
      ...(definition.episodic?.follows !== undefined && followedScriptStage(workflowStages, definition) ? { follows: definition.episodic.follows } : {}),
      ...((gate => gate ? { upstreamPending: gate.episodes } : {})(scriptUpstreamGate({ stages: workflowStages, stage: definition, run, documents, episodes }))),
      ...(definition.episodic && run?.status === 'stage_done' && script.totalEpisodes ? { pendingEpisodes: episodes.filter(episode => episode.number <= script.totalEpisodes!
        && !documents.some(document => document.episodeId === episode.id && definition.deliverable.some(item => item.docType === document.docType) && document.finalizedVersion)).length } : {}),
    }))
    const activeRun = runs.find((run) => !['idle', 'stage_done'].includes(run.status))
    return { script, stages, episodes, documents, ...(activeRun ? { activeRun } : {}) }
  }

  private notFound() {
    return new HttpError(404, 'SCRIPT_NOT_FOUND', { fallbackMessage: 'Script not found.' })
  }

  private episodeNotFound() {
    return new HttpError(404, 'SCRIPT_EPISODE_NOT_FOUND', { fallbackMessage: 'Script episode not found.' })
  }
}
