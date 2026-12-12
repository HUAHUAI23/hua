import { z } from 'zod'

import type { AgentTool, JobResult, ToolContext } from '../../../agent-kernel/public/capability'
import { JOB_KINDS, type EditSource, type ProductionPorts } from '../ports'
import { assetImageRunResult } from './generation'
import { PACK, attributeRequest, callerContextOf, chainFailure, defineTool, existingWorkspaceOf, label, text, workspaceOf, writeFields } from './shared'

const EDIT_TIMEOUT_MS = 2 * 60 * 60_000
/** Pictures one edit takes, under whatever the image model accepts (see the asset edit executor). */
const MAX_PICTURES = 6

const picture = z.object({
  from: z.enum(['attachment', 'current', 'asset_image', 'media']).describe('"attachment": a file the person attached (its handle); "current": the target state\'s current image; "asset_image": an image or state ref of the library; "media": a file uploaded in the workspace panel (its id).'),
  ref: z.string().trim().min(1).max(300).optional().describe('The attachment handle, or the image / state ref. Not used for "current".'),
  role: z.enum(['base', 'reference']).describe('"base": the picture that is edited (at most one); "reference": a picture that lends what its note says.'),
  note: z.string().trim().max(400).optional().describe('What this picture contributes, e.g. what to take from it.'),
})

/**
 * Editing an asset's image from pictures (docs/design/agent-plaza/12): one call plans the edit,
 * renders it and attaches the result. The plan comes from a chain run; when it lands, the same job
 * goes on with the image runs (`continueWith`), and their end is read as any reference images are.
 */
export const assetEditTools = (ports: ProductionPorts): AgentTool[] => [
  defineTool({
    name: 'edit_asset_image',
    description: text(
      'Make a reference image of an asset from pictures: edit a base picture (an attached photo or screenshot, the state\'s current image, or another library image) and take what the notes say from reference pictures. Use it whenever the person wants an image made from, based on, or changed after a picture; use_attached_image only when the person says a picture simply IS how something looks. "replace" makes the result the state\'s main image even when the current one is the person\'s own (the old one is kept); without it the result waits as a candidate the person adopts. Plans, renders and attaches in one call; rendering costs credits.',
      '依据图片生成资产参考图：以一张底图（用户附带的照片或截图、该状态的当前图，或资产库里的其他图）为基础修改，并按说明从参考图中取用相应部分。只要用户想基于某张图、照着某张图或在某张图上改出图片，就用它；只有用户说某张图本身就是某物的样子时才用 use_attached_image。replace 表示结果成为该状态的主图，即使当前主图是用户自己的图（原图保留）；不设时结果作为候选，由用户决定是否采用。一次调用完成规划、生成和挂到资产；生成会消耗积分。'),
    parameters: z.object({
      target: z.string().trim().min(1).max(200).describe('Ref of the asset or asset state whose image is made.'),
      pictures: z.array(picture).min(1).max(MAX_PICTURES),
      replace: z.boolean().optional().describe('Make the result the main image. Defaults to true when a base picture is given.'),
      view: z.string().trim().min(1).max(120).optional().describe('Render key of a reference view other than the main image, from the state.'),
      ...writeFields,
    }),
    // A key checkpoint: the person asked for this picture, so they review what it became.
    kind: 'job', sideEffect: 'spend', direct: true, requires: ['assets'], reads: ['style'], produces: ['assets'], checkpoint: 'assets', keyCheckpoint: true,
    describe: (args, locale) => ({ title: label(locale, 'Edit an asset image', '资产改图'), items: [{ label: args.target, detail: `${args.pictures.length} ${label(locale, 'pictures', '张图片')}` }] }),
    estimate: async (context, args) => ports.canvas.estimateImageEdit
      ? ports.canvas.estimateImageEdit(context, await workspaceOf(context), { inputs: args.pictures.length })
      : { units: [{ label: label(context.locale, 'edited image', '改图'), count: 1 }] },
    execute: async (context, args) => {
      if (args.pictures.filter(item => item.role === 'base').length > 1) return { status: 'error', summary: 'Give at most one base picture; the others are references.' }
      const sources: EditSource[] = []
      for (const item of args.pictures) {
        if (item.from === 'current') { sources.push({ kind: 'current', role: item.role, ...(item.note ? { note: item.note } : {}) }); continue }
        if (!item.ref) return { status: 'error', summary: `A picture from "${item.from}" needs its ref.` }
        if (item.from === 'asset_image') { sources.push({ kind: 'asset_image', ref: item.ref, role: item.role, ...(item.note ? { note: item.note } : {}) }); continue }
        if (item.from === 'media') { sources.push({ kind: 'media', ref: item.ref, role: item.role, ...(item.note ? { note: item.note } : {}) }); continue }
        const attachment = await context.attachment(item.ref)
        if (!attachment) return { status: 'error', summary: `No attachment ${item.ref} in this conversation. Handles are shown next to attached files.` }
        if (attachment.kind !== 'image') return { status: 'error', summary: `"${attachment.name}" is not an image.` }
        sources.push({ kind: 'media', ref: attachment.ref, role: item.role, note: item.note ?? attachment.name })
      }
      const replace = args.replace ?? sources.some(source => source.role === 'base')
      const workspace = await workspaceOf(context)
      const words = await attributeRequest(context, args.request, args.instruction)
      const { runId } = await ports.chains.invoke(context, workspace, {
        ...await callerContextOf(context),
        chain: 'assets_revise', intent: { kind: 'edit_image', target: args.target, ...(args.view ? { renderKey: args.view } : {}), sources, replace },
        request: words.request, idempotencyKey: context.idempotencyKey, ...(words.instruction ? { instruction: words.instruction } : {}),
      })
      return { status: 'started', summary: `The edit of ${args.target} is being planned; it is rendered and attached when the plan is ready.`,
        job: { title: label(context.locale, 'Edit an asset image', '资产改图'), targets: [{ kind: JOB_KINDS.chain, refId: runId }], timeoutMs: EDIT_TIMEOUT_MS } }
    },
    reconcile: async context => {
      const workspace = existingWorkspaceOf(context)
      if (!workspace) return undefined
      const accepted = await ports.chains.reconcile(context, workspace, { chain: 'assets_revise', idempotencyKey: context.idempotencyKey })
      if (!accepted) return undefined
      return { status: 'succeeded', receipt: { runId: accepted.runId, status: accepted.status }, result: { status: 'started', summary: 'The edit run was recovered from its idempotency receipt.',
        job: { title: 'Asset image edit', targets: [{ kind: JOB_KINDS.chain, refId: accepted.runId }], timeoutMs: EDIT_TIMEOUT_MS } } }
    },
    complete: async (context, args, outcome): Promise<JobResult> => {
      const later = outcome.targets.filter(target => target.kind !== JOB_KINDS.chain)
      // Second half: the edited image was rendered (and maybe is being attached); read it as any reference image.
      if (later.length) return assetImageRunResult(ports, context, { targets: later })
      const chain = outcome.targets.find(target => target.kind === JOB_KINDS.chain)
      if (!chain) return { status: 'failed', summary: 'The edit run could not be found; read the workspace for the current state.' }
      const result = await ports.chains.outcome(context, chain.refId)
      const failure = chainFailure(result, 'Planning the edit')
      if (failure) return failure
      const workspace = existingWorkspaceOf(context)
      if (workspace) await ports.assets.linkToEpisode?.(context, workspace, [args.target])
      if (!result.plan?.planId) return { status: 'failed', summary: `No image was planned. The editor said: ${result.text.slice(0, 600)}` }
      return renderPlan(ports, context, result.plan.planId, args.target)
    },
    cancel: async (context, _args, targets) => {
      for (const target of targets) {
        if (target.kind === JOB_KINDS.chain) await ports.chains.cancel(context, target.refId)
        else await ports.canvas.cancelRun(context, target.refId)
      }
    },
  }),
  defineTool({
    name: 'adopt_asset_image',
    description: text(
      'Take an image that waits as a candidate (rendered while the person\'s own image was kept) as its state\'s main image. The person decides; the state lists candidates per state.',
      '把等待中的候选图（在用户自己的图被保留时生成的图）设为该状态的主图。由用户决定；state 会列出各状态的候选数。'),
    parameters: z.object({ asset: z.string().trim().min(1).max(200), candidate: z.string().trim().min(1).max(40) }),
    kind: 'instant', sideEffect: 'draft', local: true, direct: true, personOnly: true, requires: ['assets'], produces: ['assets'],
    execute: async (context, args) => {
      const workspace = existingWorkspaceOf(context)
      if (!workspace || !ports.assets.adopt) return { status: 'error', summary: 'There is nothing to adopt.' }
      const adopted = await ports.assets.adopt(context, workspace, args)
      if ('problem' in adopted) return { status: 'error', summary: adopted.problem }
      return { status: 'ok', summary: `The person adopted a new main image for ${adopted.assetName} (${adopted.stateRef}).`, artifacts: [{ pack: PACK, kind: 'assets' }] }
    },
  }),
]

/** Places the edit's plan and starts its render; the job goes on with the runs. */
const renderPlan = async (ports: ProductionPorts, context: ToolContext, planId: string, target: string): Promise<JobResult> => {
  const workspace = await workspaceOf(context)
  const placed = await ports.canvas.placeAssetImages(context, workspace, { planId })
  if (!placed.nodeIds.length) return { status: 'failed', summary: `The edit of ${target} was planned (${planId}) but nothing could be placed for rendering${placed.outdated?.length ? `: it was planned for an earlier description of ${placed.outdated.join(', ')}` : ''}.` }
  const started = await ports.canvas.runAssetImages(context, workspace, { sectionId: placed.sectionId, nodeIds: placed.nodeIds,
    idempotencyKey: `${context.idempotencyKey}:render`, again: placed.nodeIds })
  if (!started.runIds.length) return { status: 'failed', summary: `The edit of ${target} could not start rendering${started.refused?.length ? `: ${[...new Set(started.refused.map(entry => entry.reason))].join('; ')}` : ''}.` }
  return { status: 'succeeded', summary: `The edit of ${target} is rendering.`, continueWith: { targets: started.runIds.map(refId => ({ kind: JOB_KINDS.run, refId })), timeoutMs: EDIT_TIMEOUT_MS } }
}
