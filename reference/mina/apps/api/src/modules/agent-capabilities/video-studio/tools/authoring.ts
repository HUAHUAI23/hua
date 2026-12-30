import { visualImpact } from '../visual-inputs'
import { z } from 'zod'

import type { AgentTool, JobResult, ToolContext } from '../../../agent-kernel/public/capability'
import { digest } from '../../../agent-kernel/public/execution-identity'
import { describeImagePlan, imagePlanOf } from '../image-plan'
import { compileSelection } from './shot-selection'
import { JOB_KINDS, type ChainIntent, type ProductionChain, type ProductionPorts, type ProductionWorkspace } from '../ports'
import { PACK, attachmentsField, attributeRequest, callerContextOf, chainFailure, chainRunOf, chainExecution, defineTool, existingWorkspaceOf, label, resolveAttachments, text, workspaceOf, writeFields } from './shared'

const CHAIN_TIMEOUT_MS = 70 * 60_000

const plannedReason: Record<string, string> = {
  required_reference_missing_or_stale: 'the state has no image for it',
  missing_inheritance_reference: 'a state derived from it needs its image as a base',
  existing_image_outdated: 'the state\'s image was made before its description or population changed',
  explicit_remake: 'a remake was asked for',
}

/** Why each image was planned, in the plan's own words; empty when the chain recorded none. */
const plannedWhy = (planned: ReadonlyArray<{ state: string; view: string; reason: string }> | undefined): string => planned?.length
  ? ` Planned: ${planned.map(entry => `${entry.state} ${entry.view} (${plannedReason[entry.reason] ?? entry.reason})`).join('; ')}.` : ''

/**
 * The writing capabilities. Each is one production chain started with an explicit intent, so the
 * chain does not read the request again to work out what was meant (docs/design/agent-plaza/07
 * §2). The chain brings its own context, prompts and quality checks; the caller says what is
 * wanted and gets back handles and counts, never the text.
 */
/** Each #shot block's text length, by its [sh_…] id. */
const shotLengths = (storyboard: string): Map<string, number> => {
  const lengths = new Map<string, number>()
  for (const block of storyboard.split(/\n(?=#shot\b)/)) {
    const id = /^#shot[^\n]*?\[(sh_[a-z0-9]+)\]/.exec(block.trim())?.[1]
    if (id) lengths.set(id, block.trim().length)
  }
  return lengths
}

/** Shots that kept their id but lost most of their text from one version to the next. */
const shrunkShots = async (ports: ProductionPorts, context: ToolContext, workspace: ProductionWorkspace, version: number) => {
  const read = (at: number) => ports.reader.document(context, workspace, 'storyboard', { offset: 0, limit: 1_000_000, version: at }).catch(() => undefined)
  const [before, after] = await Promise.all([read(version - 1), read(version)])
  if (!before || !after) return []
  const previous = shotLengths(before.text)
  return [...shotLengths(after.text)].flatMap(([id, length]) => {
    const was = previous.get(id)
    return was && was - length > 200 && length < was / 2 ? [{ id, before: was, after: length }] : []
  })
}

export const authoringTools = (ports: ProductionPorts): AgentTool[] => {
  const start = async (context: ToolContext, input: { chain: ProductionChain; intent: ChainIntent; request: string; instruction?: string | undefined; title: string; summary: string; attachments?: readonly string[] | undefined }) => {
    const resolved = await resolveAttachments(context, input.attachments)
    if ('problem' in resolved) return { status: 'error' as const, summary: resolved.problem }
    const workspace = await workspaceOf(context)
    const words = await attributeRequest(context, input.request, input.instruction)
    const { runId } = await ports.chains.invoke(context, workspace, {
      ...await callerContextOf(context),
      chain: input.chain, intent: input.intent, request: words.request, idempotencyKey: context.idempotencyKey,
      ...(words.instruction ? { instruction: words.instruction } : {}),
      ...(resolved.attachments.length ? { attachments: resolved.attachments } : {}),
    })
    return { status: 'started' as const, summary: input.summary, job: { title: input.title, targets: [{ kind: JOB_KINDS.chain, refId: runId }], timeoutMs: CHAIN_TIMEOUT_MS } }
  }
  const outcomeOf = async (context: ToolContext, outcome: Parameters<NonNullable<AgentTool['complete']>>[2]) => {
    const run = chainRunOf(outcome)
    return run ? ports.chains.outcome(context, run.refId) : undefined
  }
  const cancel: AgentTool['cancel'] = async (context, _args, targets) => { for (const target of targets) await ports.chains.cancel(context, target.refId) }
  /**
   * What a new style version changed, in full, and which states' images and which compiled shots were
   * made under an earlier one. Facts only: the images stay bound, and whether any is worth making
   * again is a judgment about what the change touches (docs/design/agent-plaza/35 §C3).
   */
  const styleChangeFacts = async (context: ToolContext, version: number | undefined): Promise<string> => {
    const workspace = existingWorkspaceOf(context)
    if (!workspace || !version) return ''
    const [change, overview] = await Promise.all([
      ports.reader.styleChange?.(context, workspace, version).catch(() => undefined),
      ports.reader.overview(context, workspace).catch(() => undefined),
    ])
    const lines: string[] = []
    if (change?.changed.length) lines.push(`What v${version} changed:`, ...change.changed.map(entry => `- ${entry.field}\n  before: ${entry.before || '(empty)'}\n  after: ${entry.after || '(empty)'}`))
    const earlier = overview?.assets.flatMap(asset => asset.states.filter(state => state.outdated?.reasons.includes('style')).map(state => state.ref)) ?? []
    if (earlier.length) lines.push(`States whose bound image was made under an earlier style (still bound): ${earlier.join(', ')}.`)
    const shots = overview?.shots.filter(shot => shot.staleReasons?.includes('style_changed')).map(shot => `#${shot.index} ${shot.id}`) ?? []
    if (shots.length) lines.push(`Compiled shots made under an earlier style: ${shots.join(', ')}.`)
    return lines.length ? `\n${lines.join('\n')}` : ''
  }
  const lost: JobResult = { status: 'failed', summary: 'The run could not be found; read the workspace for the current state.' }
  const reconcileChain = (chain: ProductionChain, title: string): NonNullable<AgentTool['reconcile']> => async context => {
    const workspace = existingWorkspaceOf(context)
    if (!workspace) return undefined
    const accepted = await ports.chains.reconcile(context, workspace, { chain, idempotencyKey: context.idempotencyKey })
    if (!accepted) return undefined
    return { status: 'succeeded', receipt: { runId: accepted.runId, status: accepted.status }, result: {
      status: 'started', summary: 'The existing production run was recovered from its idempotency receipt.',
      job: { title, targets: [{ kind: JOB_KINDS.chain, refId: accepted.runId }], timeoutMs: CHAIN_TIMEOUT_MS },
    } }
  }

  const assetOutcome = (action: 'extract' | 'revise' | 'retry'): NonNullable<AgentTool['complete']> => async (context, _args, outcome) => {
    const result = await outcomeOf(context, outcome)
    if (!result) return lost
    const failure = chainFailure(result, ({ extract: 'Extracting assets', revise: 'Revising assets', retry: 'Retrying the image plan' })[action])
    if (failure) return failure
    const plan = imagePlanOf(result)
    if (action === 'retry' && !plan) return { status: 'failed', summary: result.text.slice(0, 600) || 'The requested image plan could not be updated.' }
    const changes = result.assetChanges
    const incomplete = Boolean(plan?.failed || plan?.blocked || changes?.rejected || changes?.unresolved)
    const facts = action === 'retry' ? '' : changes?.summary ?? result.text.slice(0, 600)
    return {
      ...(plan?.planId ? { reviewContinuation: plan.planId } : {}),
      status: incomplete ? (action === 'retry' && !plan?.ready ? 'failed' : 'partial') : 'succeeded',
      summary: [facts, plan ? describeImagePlan(plan) + plannedWhy(result.plan?.plannedImages) : 'No reference images planned.'].filter(Boolean).join(' '),
      data: { ...(plan ? { imagePlanId: plan.planId, plannedImages: plan.ready, imagePlan: plan } : {}),
        ...(changes?.rejected ? { rejected: changes.rejected } : {}), ...(changes?.unresolved ? { unresolved: changes.unresolved } : {}) },
      ...(action === 'retry' ? {} : { artifacts: [{ pack: PACK, kind: 'assets', label: label(context.locale, 'Asset list', '资产清单'),
        ...(changes?.refs?.length ? { refs: changes.refs.slice(0, 30) } : {}) }] }),
    }
  }

  return [
    defineTool({
      name: 'write_script',
      description: text(
        'Write or revise the script. "generate" uses the supplied material and brief. "revise" changes the requested scope of the current version or the one selected by "from". Source wording, user requirements and inferred content can have different origins.',
        '撰写或修订文案。generate 依据所提供的材料和需求摘要创作。revise 在当前版本或 from 指定的版本上修改委托范围内的内容。源文、用户要求与推断各自有依据。'),
      parameters: z.object({ mode: z.enum(['generate', 'revise']), ...writeFields, ...attachmentsField,
        from: z.number().int().min(1).optional().describe('With "revise": an earlier version of the script to start from, when the person wants to build on that one. The current version when absent.') }),
      kind: 'job', execution: chainExecution, sideEffect: 'draft', requires: [], reads: ['reference'], produces: ['script'], checkpoint: 'script', keyCheckpoint: true,
      execute: async (context, args) => {
        const from = args.mode === 'revise' ? args.from : undefined
        if (from) {
          const workspace = existingWorkspaceOf(context)
          const current = workspace ? await ports.reader.document(context, workspace, 'script', { offset: 0, limit: 1 }) : undefined
          if (!current) return { status: 'error', summary: 'There is no script yet to revise.' }
          if (from > current.version) return { status: 'error', summary: `The script is at v${current.version}; there is no v${from}.` }
        }
        return start(context, {
        chain: 'screenplay', intent: args.mode === 'revise' ? { kind: 'revise', ...(from ? { baseVersion: from } : {}) } : { kind: 'generate' },
        request: args.request, instruction: args.instruction, attachments: args.attachments,
        title: label(context.locale, args.mode === 'revise' ? 'Revise the script' : 'Write the script', args.mode === 'revise' ? '修订文案' : '撰写文案'),
        summary: 'The script is being written.' })
      },
      reconcile: reconcileChain('screenplay', 'Script writing'),
      complete: async (context, _args, outcome) => {
        const result = await outcomeOf(context, outcome)
        if (!result) return lost
        const failure = chainFailure(result, 'Writing the script')
        if (failure) return failure
        if (!result.document) return { status: 'failed', summary: `No script was saved. The writer said: ${result.text.slice(0, 800)}` }
        return { status: 'succeeded', summary: `Script v${result.document.version} saved (${result.document.characters} characters).`,
          data: { document: result.document },
          artifacts: [{ pack: PACK, kind: 'script', id: result.document.id, version: result.document.version, label: label(context.locale, 'Script', '文案') }] }
      },
      cancel,
    }),
    defineTool({
      name: 'set_style',
      description: text(
        'Set or change the shared style profile for images and videos based on the script and the request. A new profile affects future generation. Existing media retain their earlier appearance. Asset descriptions belong to revise_assets.',
        '依据文案与委托设定或修改图片和视频共用的项目风格。新风格作用于后续生成，已有媒体保留原外观。资产描述由 revise_assets 修改。'),
      parameters: z.object({ ...writeFields, ...attachmentsField }),
      kind: 'job', execution: chainExecution, sideEffect: 'draft', requires: ['script'], reviewInputs: ['script'], reads: ['reference'], produces: ['style'], checkpoint: 'style', keyCheckpoint: true,
      execute: (context, args) => start(context, {
        chain: 'style', intent: { kind: 'generate' }, attachments:args.attachments, request: args.request, instruction: args.instruction,
        title: label(context.locale, 'Set the style', '设定风格'), summary: 'The style is being written.' }),
      reconcile: reconcileChain('style', 'Style writing'),
      complete: async (context, _args, outcome) => {
        const result = await outcomeOf(context, outcome)
        if (!result) return lost
        const failure = chainFailure(result, 'Setting the style')
        if (failure) return failure
        return { status: 'succeeded', summary: `Style saved${result.styleVersion ? ` (v${result.styleVersion})` : ''}.${await styleChangeFacts(context, result.styleVersion)}`,
          artifacts: [{ pack: PACK, kind: 'style', ...(result.styleVersion ? { version: result.styleVersion } : {}), label: label(context.locale, 'Style', '风格') }] }
      },
      cancel,
    }),
    defineTool({
      name: 'extract_assets', reviewAtDelivery: 'revision',
      description: text(
        'Extract identities and states from the current script with the current style in place. The result reports asset changes, a reference image plan when applicable, and unresolved items. Planning produces no images and grants no generation permission.',
        '在已有文案和风格的基础上提取出场身份及其状态。结果记录资产变更、适用时的参考图计划和未就绪项。规划不产生图片，也不授权生成。'),
      parameters: z.object({ ...writeFields, ...attachmentsField }),
      kind: 'job', execution: chainExecution, sideEffect: 'draft', requires: ['script', 'style'], reviewInputs: ['script', 'style'], reads: ['reference'], produces: ['assets'], checkpoint: 'assets', keyCheckpoint: true,
      execute: (context, args) => start(context, {
        chain: 'assets_extract', intent: { kind: 'extract_episode' }, request: args.request, instruction: args.instruction, attachments: args.attachments,
        title: label(context.locale, 'Extract assets', '抽取资产'), summary: 'Assets are being extracted from the script.' }),
      reconcile: reconcileChain('assets_extract', 'Asset extraction'),
      complete: assetOutcome('extract'),
      cancel,
    }),
    defineTool({
      name: 'revise_assets', reviewAtDelivery: true,
      selectedRefs: (args, kind) => kind === 'assets' ? args.editRefs : undefined,
      description: text(
        'Change the asset library as the person states: rename, merge duplicates, change a description or a state, add a named asset or state, delete an asset or state, or plan a reference image again. A deleted asset leaves the library with its states and images; an asset only described as retired stays in it, and later steps still read it. The request is read for its details by the asset editor, so pass the person\'s words in full. Use extract_assets instead when assets should be read out of the script.',
        '按用户的陈述修改资产库：改名、合并重复项、修改描述或状态、新增指定的资产或状态、删除资产或状态，或重新规划某张参考图。删除的资产连同状态和图片离开资产库；只在描述里写成停用的资产仍在库里，后续步骤照样读到它。资产编辑器会从请求里读取细节，所以要完整传入用户原话。需要从文案里读出资产时改用 extract_assets。'),
      parameters: z.object({ ...writeFields, ...attachmentsField,
        editRefs: z.array(z.string().min(1).max(200)).min(1).max(100).optional().describe('Exact asset or state refs for description or state changes only. Other operations or uncertain scope use the full request.'),
        request: z.string().trim().min(1).max(8_000).describe('The person\'s own words describing the change, verbatim.') }),
      kind: 'job', execution: chainExecution, sideEffect: 'draft', requires: ['script', 'style', 'assets'], reviewInputs: ['script', 'style'], produces: ['assets'], checkpoint: 'assets', keyCheckpoint: true,
      execute: (context, args) => start(context, {
        chain: 'assets_revise', intent: { kind: 'revise', ...(args.editRefs ? { assetEdits: args.editRefs } : {}),
          ...(context.reviewContinuation ? { priorImagePlanId: context.reviewContinuation } : {}) }, request: args.request, instruction: args.instruction, attachments: args.attachments,
        title: label(context.locale, 'Revise assets', '修订资产'), summary: 'The assets are being revised.' }),
      reconcile: reconcileChain('assets_revise', 'Asset revision'),
      complete: assetOutcome('revise'),
      cancel,
    }),
    defineTool({
      name: 'retry_asset_plan',
      description: text(
        'Retry only unresolved reference image prompts in the current named image plan. The new plan retains its validated items. This does not change assets, render images or grant spending permission.',
        '仅补充当前指定计划中未就绪的参考图提示词。新计划保留经核验的已就绪项。此操作不会修改资产清单、生成图片或授权消费。'),
      parameters: z.object({ planId: z.string().trim().min(1).max(200) }),
      kind: 'job', execution: chainExecution, sideEffect: 'draft', direct: true,
      // Repairing prompts does not submit images or require acceptance of a partial draft.
      requires: ['script', 'style', 'assets'], reviewInputs: ['script', 'style'], reads: ['reference'], produces: ['assets'],
      execute: async (context, args) => {
        const workspace = await workspaceOf(context)
        const { imagePlan: batch } = await ports.reader.overview(context, workspace)
        const imagePlan = batch?.planId === args.planId ? batch : await ports.reader.supplementaryPlan?.(context, workspace, args.planId)
        if (!imagePlan?.canRetry || imagePlan.planId !== args.planId) return { status: 'error', summary: 'The named plan is no longer current or has no eligible unresolved items.' }
        const targetIds = imagePlan.issues.flatMap(item => item.state ? [item.state + (item.view ? '#' + item.view : '')] : [])
        if (!targetIds.length || targetIds.length !== imagePlan.issues.length) return { status: 'error', summary: 'The plan no longer identifies every affected state.' }
        return start(context, {
          chain: 'assets_extract', intent: { kind: 'fill_gaps', targetIds, retryPlanId: args.planId },
          request: '', instruction: label(context.locale, 'Retry unresolved reference image planning.', '补充未就绪的参考图规划。'),
          title: label(context.locale, 'Retry image planning', '补充参考图规划'), summary: `Retrying ${targetIds.length} unresolved items in image plan ${args.planId}.`,
        })
      },
      reconcile: reconcileChain('assets_extract', 'Image planning retry'),
      complete: assetOutcome('retry'),
      cancel,
    }),
    defineTool({
      name: 'write_storyboard',
      description: text(
        'Write the storyboard from the script. Each shot describes picture, sound, duration and references for one generation. "shots" limits a revision to listed ids. Explicit timing and count requirements come from the request. A target duration alone leaves the distribution open.',
        '依据文案撰写分镜。每镜记录一次生成的画面、声音、时长和引用。shots 将修订限定在指定标识内。明确的时间与数量约束来自用户要求，目标时长本身不限定具体分配。'),
      parameters: z.object({ ...visualImpact, ...writeFields, ...attachmentsField, shots: z.array(z.string().min(1).max(120)).min(1).max(80).optional().describe('Shot ids to rewrite; omit to write the whole storyboard.'),
        redivide: z.boolean().optional().describe('A full rewrite can change the division into shots and retire earlier ids when true. Otherwise a full revision retains existing shot ids. Incompatible with "shots".'),
        from: z.number().int().min(1).optional().describe('An earlier version of the storyboard to start from, when the person wants to build on that one (read it with read_document first). The current version when absent.') }),
      kind: 'job', execution: chainExecution, sideEffect: 'draft', requires: ['script', 'style'], reviewInputs: ['script', 'style', 'assets', 'images'], reads: ['assets', 'reference'], produces: ['storyboard'], checkpoint: 'storyboard', keyCheckpoint: true,
      execute: async (context, args) => {
        if (args.from) {
          const workspace = existingWorkspaceOf(context)
          const current = workspace ? await ports.reader.document(context, workspace, 'storyboard', { offset: 0, limit: 1 }) : undefined
          if (!current) return { status: 'error', summary: 'There is no storyboard yet to start from.' }
          if (args.from > current.currentVersion) return { status: 'error', summary: `The storyboard is at v${current.currentVersion}; there is no v${args.from}.` }
        }
        const base = args.from ? { baseVersion: args.from } : {}
        return start(context, {
          chain: 'storyboard', intent: args.shots ? { kind: 'revise', targetIds: args.shots, ...base } : { kind: 'generate', ...(args.redivide ? { redivide: true } : {}), ...base },
          request: args.request, instruction: args.instruction, attachments: args.attachments,
          title: label(context.locale, args.shots ? `Rewrite ${args.shots.length} shots` : 'Write the storyboard', args.shots ? `重写 ${args.shots.length} 个镜头` : '撰写分镜'),
          summary: 'The storyboard is being written.' })
      },
      reconcile: reconcileChain('storyboard', 'Storyboard writing'),
      complete: async (context, _args, outcome) => {
        const result = await outcomeOf(context, outcome)
        if (!result) return lost
        const failure = chainFailure(result, 'Writing the storyboard')
        if (failure) return failure
        if (!result.document) return { status: 'failed', summary: `No storyboard was saved. The writer said: ${result.text.slice(0, 800)}` }
        // A shot whose text shrank to a fraction of what it was is said: a revision that wrote a note
        // instead of the shot reads as one, and the agent can look before building on it.
        const workspace = existingWorkspaceOf(context)
        const shrunk = workspace && result.document.version > 1 ? await shrunkShots(ports, context, workspace, result.document.version) : []
        return { status: 'succeeded', summary: `Storyboard v${result.document.version} saved. The shots and their ids are in the state.${shrunk.length
          ? ` These shots are much shorter than in v${result.document.version - 1}: ${shrunk.slice(0, 20).map(shot => `${shot.id} ${shot.before} → ${shot.after} characters`).join('; ')}.` : ''}`,
          data: { document: result.document },
          artifacts: [{ pack: PACK, kind: 'storyboard', id: result.document.id, version: result.document.version, label: label(context.locale, 'Storyboard', '分镜') }] }
      },
      cancel,
    }),
    defineTool({
      name: 'compile_shots', waitsForObservations: 'assets',
      description: text(
        'Turn storyboard shots into video nodes on the canvas: the video prompt of each shot, its reference images and its generation settings. It renders nothing and costs no generation credits. "all" compiles every shot; "missing" only those not compiled yet; "stale" only those out of date; "revise" rewrites the video prompt of the given shots as the request says, and leaves their storyboard text as it is: what a shot shows is changed with write_storyboard, then compiled. Manual prompt edits are preserved. replaceEdited requests a decision on replacing those exact prompts. Compilation uses the current storyboard and can bind only available reference images.',
        '把分镜中的镜头变成画布上的视频节点：每个镜头的视频提示词、参考图与生成参数。它不生成任何内容，不消耗生成积分。all 编译全部镜头；missing 只编译尚未编译的；stale 只编译已过期的；revise 按 request 重写指定镜头的视频提示词，不改它们的分镜正文：镜头要表现的内容用 write_storyboard 改，再编译。保留手动编辑过的提示词。replaceEdited 可请求用户决定是否覆盖指定版本。编译依据当前分镜正文，只能绑定已有的参考图。'),
      parameters: z.object({ ...visualImpact,
        ...writeFields,
        scope: z.enum(['all', 'missing', 'stale', 'revise']),
        shots: z.array(z.string().min(1).max(120)).min(1).max(80).optional().describe('Shot ids; required for "revise", optional to narrow "missing" and "stale".'),
        replaceEdited: z.boolean().optional().describe('Request permission to overwrite hand-edited prompts in this scope.'),
        expectedInput: z.string().max(200).optional().describe('Input identity shown in the direct workspace confirmation.'),
      }),
      kind: 'job', execution: chainExecution, sideEffect: 'draft', requires: ['storyboard'], reads: ['assets', 'style', 'reference'], reviewInputs: ['storyboard', 'style', 'assets', 'images'],
      produces: ['shots'], checkpoint: 'shots', reviewKey: 'compilation', keyCheckpoint: true, direct: true,
      execute: async (context, args) => {
        if (args.scope === 'revise' && !args.shots?.length) return { status: 'error', summary: 'Revising needs the ids of the shots to revise.' }
        const overview = await ports.reader.overview(context, await workspaceOf(context))
        const named = args.shots ? new Set(args.shots) : undefined
        const scoped = compileSelection(overview.shots, args.scope, named)
        // A prompt the person wrote is theirs: compiling over it needs an explicit word.
        if (args.scope === 'revise' && named && scoped.length !== named.size) return { status: 'error', summary: 'A named shot no longer exists. Nothing was compiled.' }
        const manual = scoped.filter(shot => shot.promptEdited)
        let replace = false
        if (manual.length && args.replaceEdited) {
          if (context.actor === 'person') {
            if (manual.length !== 1 || !named?.has(manual[0]!.id) || manual[0]!.inputDigest && manual[0]!.inputDigest !== args.expectedInput) {
              return { status: 'error', summary: 'The manually edited prompt changed. Check the current version before replacing it.' }
            }
            replace = true
          } else {
            const subject = digest({ action: 'replace-prompts', workspace: await workspaceOf(context), storyboard: overview.storyboard,
              targets: manual.map(shot => [shot.id, shot.node, shot.inputDigest, shot.compiledPrompt]), request: args.request, instruction: args.instruction })
            const answer = await context.answeredQuestion?.(subject)
            const labels = manual.map(shot => `#${shot.index} ${shot.title}`).join(', ').slice(0, 180)
            if (!answer) return { status: 'ask', subject,
              question: label(context.locale, `Replace your manually edited video prompts for ${labels}?`, `要覆盖你手动编辑过的视频提示词吗？${labels}`),
              options: [{ id: 'keep', label: label(context.locale, 'Keep my prompts', '保留手改提示词') },
                { id: 'replace', label: label(context.locale, 'Replace these prompts', '覆盖这些提示词') }], allowCustom: true }
            replace = answer.optionId === 'replace'
          }
        }
        const kept = replace ? [] : manual
        const targets = scoped.filter(shot => !kept.includes(shot))
        const keptNote = kept.length ? ` Kept the prompt the person edited by hand: ${kept.map(shot => `#${shot.index} ${shot.id}`).join(', ')}.` : ''
        // Kept shots are still in scope (a kept stale shot is still out of date): say so, never "nothing to do".
        if (!targets.length) return { status: 'ok', summary: kept.length
          ? `${scoped.length} shot${scoped.length === 1 ? '' : 's'} in scope; none compiled.${keptNote}`
          : args.scope === 'missing' ? 'Every shot is already compiled.' : args.scope === 'stale' ? 'No compiled shot is out of date.' : 'No shot to compile.' }
        const whole = args.scope === 'all' && !named && !kept.length
        const started = await start(context, {
          chain: 'shots_compile', request: args.request, instruction: args.instruction,
          intent: whole ? { kind: 'compile_episode' } : { kind: 'fill_gaps', targetIds: targets.map(shot => shot.id) },
          title: args.scope === 'revise' ? label(context.locale, `Revise ${targets.length} shot prompts`, `修订 ${targets.length} 个镜头的提示词`)
            : label(context.locale, 'Compile shots', '编译镜头'),
          summary: `The shots are being compiled into video nodes.${keptNote}` })
        return started
      },
      reconcile: reconcileChain('shots_compile', 'Shot compilation'),
      complete: async (context, _args, outcome) => {
        const result = await outcomeOf(context, outcome)
        if (!result) return lost
        const failure = chainFailure(result, 'Compiling the shots')
        if (failure) return failure
        const overview = await ports.reader.overview(context, await workspaceOf(context))
        const missing = overview.shots.filter(shot => shot.status === 'not_compiled')
        const compiled = overview.shots.length - missing.length
        // What the chain said about the shots it left out is the only place their reasons are given.
        const left = missing.length ? ` Not compiled: ${missing.slice(0, 20).map(shot => `#${shot.index} ${shot.id}`).join(', ')}.${result.text ? ` The compiler reported: ${result.text.slice(0, 800)}` : ''}` : ''
        const warnings = result.plan?.warnings ?? 0
        // A ref the storyboard names that did not reach the shot is said in the summary, shot by shot:
        // that shot runs without the person, place or object's image.
        const unbound = new Map<string, Set<string>>()
        for (const warning of result.plan?.warningDetails ?? []) {
          if (warning.code !== 'source_reference_stale') continue
          for (const ref of warning.message?.match(/@[a-z]+_[a-z0-9][a-z0-9-]*/g) ?? []) unbound.set(warning.shot, (unbound.get(warning.shot) ?? new Set()).add(ref))
        }
        const unboundNote = unbound.size ? ` ${unbound.size} shot${unbound.size === 1 ? '' : 's'} compiled without refs their storyboard names, so without those images: ${[...unbound].slice(0, 20).map(([shot, refs]) => `${shot} (${[...refs].join(', ')})`).join('; ')}.` : ''
        return { status: !compiled ? 'failed' : result.plan?.blocked || result.plan?.failed ? 'partial' : 'succeeded',
          summary: `${compiled} of ${overview.shots.length} shots are compiled.${result.plan?.blocked ? ` ${result.plan.blocked} have blocked references.` : ''}${result.plan?.failed ? ` ${result.plan.failed} could not be compiled.` : ''}${unboundNote}${warnings ? ` ${warnings} non-blocking compiler warning${warnings === 1 ? '' : 's'} were recorded.` : ''}${left}`,
          ...(warnings ? { data: { warningCount: warnings, ...(result.plan?.warningDetails?.length ? { warnings: result.plan.warningDetails } : {}) } } : {}),
          artifacts: [{ pack: PACK, kind: 'shots', label: label(context.locale, 'Compiled shots', '分镜转视频 · 编译结果') }] }
      },
      cancel,
    }),
  ]
}
