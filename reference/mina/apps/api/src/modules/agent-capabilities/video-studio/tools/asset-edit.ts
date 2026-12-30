import { z } from 'zod'

import type { AgentTool, JobResult } from '../../../agent-kernel/public/capability'
import { JOB_KINDS, type EditSource, type ProductionPorts } from '../ports'
import { assetImageRunResult } from './generation'
import { PACK, attributeRequest, callerContextOf, chainFailure, chainExecution, defineTool, existingWorkspaceOf, label, text, workspaceOf, writeFields } from './shared'

const EDIT_TIMEOUT_MS = 2 * 60 * 60_000
/** Pictures one edit takes, under whatever the image model accepts (see the asset edit executor). */
const MAX_PICTURES = 6

const picture = z.object({
  from: z.enum(['attachment', 'current', 'asset_image', 'media']).describe('"attachment": a file the person attached (its handle); "current": the target state\'s current image; "asset_image": an image or state ref of the library; "media": a file uploaded in the workspace panel (its id).'),
  ref: z.string().trim().min(1).max(300).optional().describe('The attachment handle, or the image / state ref. Not used for "current".'),
  role: z.enum(['base', 'reference']).describe('"base": the picture that is edited (at most one); "reference": a picture that lends what its note says.'),
  note: z.string().trim().max(400).optional().describe('What this picture contributes to the edit.'),
})

/** Planning ends with a candidate. Rendering requires a separate, priced admission. */
export const assetEditTools = (ports: ProductionPorts): AgentTool[] => [
  defineTool({
    name: 'edit_asset_image',
    description: text(
      'Make a reference image of an asset from pictures: edit a base picture (an attached photo or screenshot, the state\'s current image, or another library image) and take what the notes say from reference pictures. Use it whenever the person wants an image made from, based on, or changed after a picture; use_attached_image only when the person says a picture simply IS how something looks. "replace" makes the result the state\'s main image even when the current one is the person\'s own (the old one is kept); use resultPolicy to add a picture, keep a candidate or explicitly replace the primary. The default is candidate. Returns a candidate only. Pass its exact imagePlanId as planId to generate_asset_images for a separate generation decision.',
      '依据图片生成资产参考图：以一张底图（用户附带的照片或截图、该状态的当前图，或资产库里的其他图）为基础修改，并按说明从参考图中取用相应部分。只要用户想基于某张图、照着某张图或在某张图上改出图片，就用它；只有用户说某张图本身就是某物的样子时才用 use_attached_image。replace 表示结果成为该状态的主图，即使当前主图是用户自己的图（原图保留）；默认保留为候选。resultPolicy=additional 直接新增一张补充图，primary 明确替换主图。仅返回候选方案，随后把返回的 imagePlanId 作为 planId 传给 generate_asset_images，由用户单独确认生成。'),
    parameters: z.object({
      target: z.string().trim().min(1).max(200).describe('Asset, state or exact img_ ref. With an img_ target, current means that exact picture.'),
      pictures: z.array(picture).min(1).max(MAX_PICTURES),
      resultPolicy: z.enum(['primary', 'additional', 'candidate']).optional().describe('Where to put the new picture. Defaults to candidate.'),
      replace: z.boolean().optional().describe('true means primary, false means candidate. Omit when using resultPolicy.'),
      ...writeFields,
    }),
    kind: 'job', execution: chainExecution, sideEffect: 'draft', direct: true, requires: ['assets'], reads: ['style'], produces: ['assets'],
    describe: (args, locale) => ({ title: label(locale, 'Edit an asset image', '资产改图'), items: [{ label: args.target, detail: `${args.pictures.length} ${label(locale, 'pictures', '张图片')}` }] }),
    execute: async (context, args) => {
      if (args.pictures.filter(item => item.role === 'base').length > 1) return { status: 'error', summary: 'Give at most one base picture; the others are references.' }
      const sources: EditSource[] = []
      for (const item of args.pictures) {
        if (item.from === 'current') { sources.push({ kind: 'current', role: item.role, ...(item.note ? { note: item.note } : {}) }); continue }
        if (!item.ref) return { status: 'error', summary: `A picture from "${item.from}" needs its ref.` }
        if (item.from === 'asset_image' && /^\d+$/.test(item.ref)) return {
          status: 'error', summary: 'Use the exact image or state ref shown by read_workspace (assets), not an index or message number. For chat files use from=attachment with the file handle.',
        }
        if (item.from === 'asset_image') { sources.push({ kind: 'asset_image', ref: item.ref, role: item.role, ...(item.note ? { note: item.note } : {}) }); continue }
        if (item.from === 'media') { sources.push({ kind: 'media', ref: item.ref, role: item.role, ...(item.note ? { note: item.note } : {}) }); continue }
        const attachment = await context.attachment(item.ref)
        if (!attachment) return { status: 'error', summary: `No attachment ${item.ref} in this conversation. Handles are shown next to attached files.` }
        if (attachment.kind !== 'image') return { status: 'error', summary: `"${attachment.name}" is not an image.` }
        sources.push({ kind: 'media', ref: attachment.ref, role: item.role, note: item.note ?? attachment.name })
      }
      if (args.replace !== undefined && args.resultPolicy) return { status: 'error', summary: 'Choose resultPolicy or replace, not both.' }
      const replace = args.resultPolicy ? args.resultPolicy === 'primary' : args.replace === true
      const workspace = await workspaceOf(context)
      const words = await attributeRequest(context, args.request, args.instruction)
      const { runId } = await ports.chains.invoke(context, workspace, {
        ...await callerContextOf(context),
        chain: 'assets_revise', intent: { kind: 'edit_image', target: args.target, sources, replace, resultPolicy: args.resultPolicy ?? (replace ? 'primary' : 'candidate') },
        request: words.request, idempotencyKey: context.idempotencyKey, ...(words.instruction ? { instruction: words.instruction } : {}),
      })
      return { status: 'started', summary: `The edit of ${args.target} is being planned. Rendering requires a separate request.`,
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
      // Older jobs may already have admitted runs. Only inspect those receipts.
      if (later.length) return assetImageRunResult(ports, context, { targets: later })
      const chain = outcome.targets.find(target => target.kind === JOB_KINDS.chain)
      if (!chain) return { status: 'failed', summary: 'The edit run could not be found; read the workspace for the current state.' }
      const result = await ports.chains.outcome(context, chain.refId)
      const failure = chainFailure(result, 'Planning the edit')
      if (failure) return failure
      if (!result.plan?.planId) return { status: 'failed', summary: `No image was planned. The editor said: ${result.text.slice(0, 600)}` }
      const { planId, items, blocked, failed } = result.plan
      if (!items || failed || blocked) return { status: 'failed', summary: `Image edit plan ${planId} is not ready (${failed} failed, ${blocked} blocked). No render started.`,
        data: { imagePlanId: planId, plannedImages: Math.max(0, items - failed - blocked), blocked, failed } }
      const replace = args.resultPolicy ? args.resultPolicy === 'primary' : args.replace === true
      return { status: 'succeeded',
        summary: `Image edit plan ${planId} for ${args.target} is ready. No render has started. Use generate_asset_images with planId "${planId}" for separate generation confirmation.`,
        suggestion: { label: label(context.locale, `Generate image · ${args.target}`, `生成参考图 · ${args.target}`),
          tool: 'generate_asset_images', args: { planId } },
        data: { stage: 'planned', imagePlanId: planId, target: args.target, replace, resultPolicy: args.resultPolicy ?? (replace ? 'primary' : 'candidate'), plannedImages: items, blocked, failed } }
    },
    cancel: async (context, _args, targets) => {
      for (const target of targets) {
        if (target.kind === JOB_KINDS.chain) await ports.chains.cancel(context, target.refId)
        else if (target.kind === JOB_KINDS.run) await ports.canvas.cancelRun(context, target.refId)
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
