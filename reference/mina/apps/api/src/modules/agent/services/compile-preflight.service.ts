import type { CompilePreflightRequest, CompilePreflightResponse } from '@mina/contracts/modules/agent/compile-preflight'
import { normalizeStoryboardText, parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import type { StoryAsset } from '@mina/contracts/modules/story-assets'

import { HttpError } from '../../../lib/http/http-error'
import type { EpisodeAssetsService } from '../../series/episode-assets.service'
import type { EpisodesService } from '../../series/episodes.service'
import type { StoryDocumentsService } from '../../series/story-documents.service'
import type { StoryAssetsService } from '../../story-assets/story-assets.service'
import { documentShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import type { WorkflowCanvasView } from '../core/chain-module'
import { createCompileReport } from '../compiler/compile-report'
import { resolveReferences } from '../compiler/reference-resolver'

export class CompilePreflightService {
  constructor(
    private readonly storyAssets: StoryAssetsService,
    private readonly storyDocuments: StoryDocumentsService,
    private readonly episodes: EpisodesService,
    private readonly episodeAssets: EpisodeAssetsService,
    private readonly workflowSnapshots?: {
      snapshotCanvas(accountId: string, workflowId: string): Promise<WorkflowCanvasView>
    },
  ) {}

  async inspect(accountId: string, input: CompilePreflightRequest): Promise<CompilePreflightResponse> {
    const scope = await this.storyAssets.resolveWorkflowScope(accountId, input.workflowId)
    const episode = await this.episodes.findEpisodeByWorkflow(accountId, input.workflowId)
    const storyboard = await this.storyDocuments.findCurrentDocument(
      accountId,
      scope,
      'storyboard',
      episode?.id,
    )
    if (!storyboard) {
      throw new HttpError(409, 'STORYBOARD_DOCUMENT_REQUIRED', {
        fallbackMessage: 'A current storyboard document is required for compile preflight.',
      })
    }
    const parsed = parseStoryboardProtocol(normalizeStoryboardText(storyboard.content))
    // Compiling uses the shots that can be read; a damaged block is reported by the shot table
    // and the compile result, it does not stop the others. Only text with no shot at all is refused.
    if (!parsed.value.length) {
      throw new HttpError(422, 'STORYBOARD_PROTOCOL_INVALID', {
        fallbackMessage: parsed.errors.map((error) => error.message).join(' '),
      })
    }
    const targetIds = input.targetIds ? new Set(input.targetIds) : undefined
    const shots = targetIds
      ? parsed.value.filter((shot) => shot.shotId && targetIds.has(shot.shotId))
      : parsed.value
    const allAssets = (await this.storyAssets.listAssets(accountId, scope, {})).items
    const episodeItems = episode ? await this.episodeAssets.listForEpisode(accountId, episode.id) : []
    const assets: StoryAsset[] = episodeItems.length > 0 ? episodeItems.map((item) => item.asset) : allAssets
    const assetByRefKey = new Map<string, StoryAsset>()
    for (const asset of assets) {
      assetByRefKey.set(asset.refKey, asset)
      for (const variant of asset.variants) {
        assetByRefKey.set(variant.refKey, asset)
      }
    }
    const imageless = new Map<string, CompilePreflightResponse['imagelessAssets'][number]>()
    for (const shot of shots) {
      const report = createCompileReport()
      resolveReferences({
        episodeUsagesByAssetId: new Map(episodeItems.map(item => [item.asset.id, item.usages ?? []])),
        ...(shot.shotId ? { shotId: shot.shotId } : {}),
        report,
        storyAssets: assets,
        text: shot.raw,
      })
      for (const blocked of report.blockedRefs) {
        if (blocked.expectedKind !== 'image' || !blocked.refKey) {
          continue
        }
        const asset = assetByRefKey.get(blocked.refKey)
        if (asset) {
          imageless.set(blocked.refKey, {
            assetType: asset.assetType,
            name: blocked.label,
            refKey: blocked.refKey,
          })
        }
      }
    }
    const canvas = this.workflowSnapshots
      ? await this.workflowSnapshots.snapshotCanvas(accountId, input.workflowId)
      : { nodes: [], shotBindings: {} }
    const shotIds = new Set(shots.flatMap((shot) => shot.shotId ? [shot.shotId] : []))
    const nodeById = new Map(canvas.nodes.map((node) => [node.id, node]))
    const staleShotIds = new Set([...documentShotBindings(canvas.shotBindings, storyboard.id)].flatMap(([shotId, binding]) => {
      const node = nodeById.get(binding.video)
      return node?.data.nodeType === 'video_generation' && shotIds.has(shotId) && node.data.mediaView?.outputResourceId
        ? [shotId]
        : []
    }))
    return {
      estimatedModelCalls: shots.length,
      imagelessAssets: [...imageless.values()],
      shotCount: shots.length,
      staleAfterRun: staleShotIds.size,
    }
  }
}
