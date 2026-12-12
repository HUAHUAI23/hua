import { z } from 'zod'

import type { AgentTool, JobResult, ToolContext } from '../../../agent-kernel/public/capability'
import { JOB_KINDS, type ChainIntent, type ProductionChain, type ProductionPorts, type ProductionWorkspace } from '../ports'
import { PACK, attachmentsField, attributeRequest, callerContextOf, chainFailure, chainRunOf, defineTool, existingWorkspaceOf, label, resolveAttachments, text, workspaceOf, writeFields } from './shared'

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
  /**
   * A planned reference image is placed on the canvas as soon as it is planned, prompt and all,
   * the way compiled shots are: the person sees what would be drawn before approving the render,
   * and generate_asset_images only runs what is already there. Placing is never fatal: the render
   * places anything still missing.
   */
  const placePlan = async (context: ToolContext, planId: string): Promise<string> => {
    const workspace = existingWorkspaceOf(context)
    if (!workspace) return ''
    try {
      const placed = await ports.canvas.placeAssetImages(context, workspace, { planId })
      return placed.nodeIds.length ? ` ${placed.nodeIds.length} reference image nodes with their prompts are on the canvas, not rendered yet.` : ''
    } catch (error) {
      return ` The planned images could not be placed on the canvas yet (${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}); rendering places them.`
    }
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

  return [
    defineTool({
      name: 'write_script',
      description: text(
        'Write or revise the script: the copy, narration or screenplay the video is made from. "generate" writes it from the person\'s material and the brief; "revise" changes the existing script as asked and keeps the rest, starting from the current version or from the earlier one named in "from". Use it whenever the wording of the video should exist or change. Later artifacts are written from the script, so settle it before the storyboard. The script records what happens; camera positions and timecodes written into it are taken by the storyboard as already decided.',
        '撰写或修订文案（script）：视频所依据的文案、旁白或剧本。generate 依据用户材料与需求摘要写出；revise 按要求修改现有文案并保留其余部分，从当前版本或 from 指定的较早版本改起。凡是视频的文字内容需要产生或改变时使用。后续产物都依据文案写成，所以在写分镜之前先把文案定下来。文案记录的是发生了什么；写进文案的机位和时间码，会被分镜当作已经定好的内容。'),
      parameters: z.object({ mode: z.enum(['generate', 'revise']), ...writeFields, ...attachmentsField,
        from: z.number().int().min(1).optional().describe('With "revise": an earlier version of the script to start from, when the person wants to build on that one. The current version when absent.') }),
      kind: 'job', sideEffect: 'draft', requires: [], reads: ['reference'], produces: ['script'], checkpoint: 'script', keyCheckpoint: true,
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
        'Set or change the visual style of the whole video: look, palette, lens and motion language, and what to avoid. Every image and video is rendered under it, so set it before reference images are generated; changing it later leaves existing images in the old style. What a product, person or place looks like is not style: that is its asset, changed with revise_assets.',
        '设定或修改整条视频的视觉风格：画面质感、色调、镜头与运动语言，以及要避免的内容。所有图片与视频都在它之下生成，所以要在生成参考图之前设定；之后再改，已生成的图片仍是旧风格。产品、人物、场景本身长什么样不属于风格，属于其资产，用 revise_assets 修改。'),
      parameters: z.object({ ...writeFields }),
      kind: 'job', sideEffect: 'draft', requires: [], reads: ['script', 'reference'], produces: ['style'], checkpoint: 'style', keyCheckpoint: true,
      execute: (context, args) => start(context, {
        chain: 'style', intent: { kind: 'generate' }, request: args.request, instruction: args.instruction,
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
      name: 'extract_assets',
      description: text(
        'Read the people, places and objects out of the current script and register them as assets with their visual states, and plan the reference images they still lack. Use it once the script is settled, and again after the script changed in a way that adds or changes who or what appears. It plans images but renders none: the result names the image plan to pass to generate_asset_images.',
        '从当前文案中读出人物、场景与物品，登记为带视觉状态的资产，并为仍缺参考图的状态规划图片。在文案定稿后使用；文案的改动新增或改变了出场的人与物时再次使用。它只规划图片、不生成图片：结果里会给出图片计划的标识，交给 generate_asset_images 使用。'),
      parameters: z.object({ ...writeFields, ...attachmentsField }),
      kind: 'job', sideEffect: 'draft', requires: ['script'], reads: ['style', 'reference'], produces: ['assets'], checkpoint: 'assets',
      execute: (context, args) => start(context, {
        chain: 'assets_extract', intent: { kind: 'extract_episode' }, request: args.request, instruction: args.instruction, attachments: args.attachments,
        title: label(context.locale, 'Extract assets', '抽取资产'), summary: 'Assets are being extracted from the script.' }),
      reconcile: reconcileChain('assets_extract', 'Asset extraction'),
      complete: async (context, _args, outcome) => {
        const result = await outcomeOf(context, outcome)
        if (!result) return lost
        const failure = chainFailure(result, 'Extracting assets')
        if (failure) return failure
        const placed = result.plan ? await placePlan(context, result.plan.planId) : ''
        return { status: 'succeeded',
          summary: `${result.assetChanges?.summary ?? 'Assets registered.'}${result.plan ? ` Image plan ${result.plan.planId}: ${result.plan.items} reference images planned${result.plan.blocked ? `, ${result.plan.blocked} blocked` : ''}.${plannedWhy(result.plan.plannedImages)}${placed}` : ' No reference images needed planning.'}`,
          data: { ...(result.plan ? { imagePlanId: result.plan.planId, plannedImages: result.plan.items } : {}) },
          artifacts: [{ pack: PACK, kind: 'assets', label: label(context.locale, 'Assets', '资产') }] }
      },
      cancel,
    }),
    defineTool({
      name: 'revise_assets',
      description: text(
        'Change the asset library as the person states: rename, merge duplicates, change a description or a state, add a named asset or state, delete an asset or state, or plan a reference image again. A deleted asset leaves the library with its states and images; an asset only described as retired stays in it, and later steps still read it. The request is read for its details by the asset editor, so pass the person\'s words in full. Use extract_assets instead when assets should be read out of the script.',
        '按用户的陈述修改资产库：改名、合并重复项、修改描述或状态、新增指定的资产或状态、删除资产或状态，或重新规划某张参考图。删除的资产连同状态和图片离开资产库；只在描述里写成停用的资产仍在库里，后续步骤照样读到它。资产编辑器会从请求里读取细节，所以要完整传入用户原话。需要从文案里读出资产时改用 extract_assets。'),
      parameters: z.object({ ...writeFields, ...attachmentsField, request: z.string().trim().min(1).max(8_000).describe('The person\'s own words describing the change, verbatim.') }),
      kind: 'job', sideEffect: 'draft', requires: ['assets'], reads: ['style'], produces: ['assets'], checkpoint: 'assets',
      execute: (context, args) => start(context, {
        chain: 'assets_revise', intent: { kind: 'revise' }, request: args.request, instruction: args.instruction, attachments: args.attachments,
        title: label(context.locale, 'Revise assets', '修订资产'), summary: 'The assets are being revised.' }),
      reconcile: reconcileChain('assets_revise', 'Asset revision'),
      complete: async (context, _args, outcome) => {
        const result = await outcomeOf(context, outcome)
        if (!result) return lost
        const failure = chainFailure(result, 'Revising assets')
        if (failure) return failure
        // What was made or changed here is used by this workspace's episode.
        const workspace = existingWorkspaceOf(context)
        if (workspace && result.assetChanges?.refs?.length) await ports.assets.linkToEpisode?.(context, workspace, result.assetChanges.refs)
        const placed = result.plan ? await placePlan(context, result.plan.planId) : ''
        return { status: 'succeeded',
          summary: `${result.assetChanges?.summary ?? result.text.slice(0, 600)}${result.plan ? ` Image plan ${result.plan.planId}: ${result.plan.items} reference images planned.${plannedWhy(result.plan.plannedImages)}${placed}` : ''}`,
          data: { ...(result.plan ? { imagePlanId: result.plan.planId, plannedImages: result.plan.items } : {}) },
          artifacts: [{ pack: PACK, kind: 'assets', label: label(context.locale, 'Assets', '资产') }] }
      },
      cancel,
    }),
    defineTool({
      name: 'write_storyboard',
      description: text(
        'Write the storyboard from the script: the ordered shots with what is seen, heard and said, their length and the assets they use. Without "shots" it writes the whole storyboard; with "shots" (ids from the state) it rewrites only those and leaves the rest untouched. A shot is one generation and may hold several cuts; the writer groups the beats into shots and sets their lengths by its own standard, within the target length. Durations and counts the person asked for belong in the request; do not set them yourself, and never require the total to equal the target exactly.',
        '依据文案撰写分镜：按顺序列出各镜头的画面、声音与对白、时长及所用资产。不带 shots 时撰写整份分镜；带 shots（取自 state 的镜头标识）时只重写这些镜头，其余保持不变。一个镜头是一次生成，内部可以有多次切镜；节拍怎样组织进镜头、每个镜头多长，由撰写者按自己的标准在目标时长内决定。用户要求的时长与数量写在 request 里；用户没说的，不要自己指定，也不要要求总时长严格等于目标。'),
      parameters: z.object({ ...writeFields, ...attachmentsField, shots: z.array(z.string().min(1).max(120)).min(1).max(80).optional().describe('Shot ids to rewrite; omit to write the whole storyboard.'),
        redivide: z.boolean().optional().describe('Rewrite the whole storyboard on a new division into shots: the person asked to merge or split shots or to change their lengths, or the state shows shots divided too finely. Earlier shots may then be merged away; without it a whole rewrite keeps every earlier shot. Not with "shots".'),
        from: z.number().int().min(1).optional().describe('An earlier version of the storyboard to start from, when the person wants to build on that one (read it with read_document first). The current version when absent.') }),
      kind: 'job', sideEffect: 'draft', requires: ['script'], reads: ['assets', 'reference'], produces: ['storyboard'], checkpoint: 'storyboard', keyCheckpoint: true,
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
      name: 'compile_shots',
      description: text(
        'Turn storyboard shots into video nodes on the canvas: the video prompt of each shot, its reference images and its generation settings. It renders nothing and costs no generation credits. "all" compiles every shot; "missing" only those not compiled yet; "stale" only those out of date; "revise" rewrites the video prompt of the given shots as the request says, and leaves their storyboard text as it is: what a shot shows is changed with write_storyboard, then compiled. A prompt the person edited by hand is kept unless "replaceEdited" is set. Compile once the storyboard is accepted and the reference images exist, so shots follow the accepted text and use the images.',
        '把分镜中的镜头变成画布上的视频节点：每个镜头的视频提示词、参考图与生成参数。它不生成任何内容，不消耗生成积分。all 编译全部镜头；missing 只编译尚未编译的；stale 只编译已过期的；revise 按 request 重写指定镜头的视频提示词，不改它们的分镜正文：镜头要表现的内容用 write_storyboard 改，再编译。用户手动改过的提示词会保留，除非设置 replaceEdited。在分镜被接受且参考图已生成之后编译，镜头才依据被接受的正文并用上这些图。'),
      parameters: z.object({
        ...writeFields,
        scope: z.enum(['all', 'missing', 'stale', 'revise']),
        shots: z.array(z.string().min(1).max(120)).min(1).max(80).optional().describe('Shot ids; required for "revise", optional to narrow "missing" and "stale".'),
        replaceEdited: z.boolean().optional().describe('Recompile shots whose prompt the person edited by hand too, replacing their edit.'),
      }),
      kind: 'job', sideEffect: 'draft', requires: ['storyboard'], reads: ['assets', 'style', 'reference'], produces: ['shots'], direct: true,
      execute: async (context, args) => {
        if (args.scope === 'revise' && !args.shots?.length) return { status: 'error', summary: 'Revising needs the ids of the shots to revise.' }
        // A revision rewrites the video prompts only; the storyboard text they are compiled from stays as it is.
        if (args.scope === 'revise') return start(context, {
          chain: 'shots_compile', request: args.request, instruction: args.instruction, intent: { kind: 'fill_gaps', targetIds: args.shots! },
          title: label(context.locale, `Revise ${args.shots!.length} shot prompts`, `修订 ${args.shots!.length} 个镜头的提示词`),
          summary: 'The shots are being compiled into video nodes.' })
        const overview = await ports.reader.overview(context, await workspaceOf(context))
        const named = args.shots ? new Set(args.shots) : undefined
        const scoped = overview.shots.filter(shot => (!named || named.has(shot.id))
          && (args.scope === 'missing' ? shot.status === 'not_compiled' : args.scope === 'stale' ? shot.stale : true))
        // A prompt the person wrote is theirs: compiling over it needs an explicit word.
        const kept = args.replaceEdited ? [] : scoped.filter(shot => shot.promptEdited)
        const targets = scoped.filter(shot => !kept.includes(shot))
        const keptNote = kept.length ? ` Kept the prompt the person edited by hand: ${kept.map(shot => `#${shot.index} ${shot.id}`).join(', ')}; set replaceEdited to replace it.` : ''
        // Kept shots are still in scope (a kept stale shot is still out of date): say so, never "nothing to do".
        if (!targets.length) return { status: 'ok', summary: kept.length
          ? `${scoped.length} shot${scoped.length === 1 ? '' : 's'} in scope; none compiled.${keptNote}`
          : args.scope === 'missing' ? 'Every shot is already compiled.' : args.scope === 'stale' ? 'No compiled shot is out of date.' : 'No shot to compile.' }
        const whole = args.scope === 'all' && !named && !kept.length
        const started = await start(context, {
          chain: 'shots_compile', request: args.request, instruction: args.instruction,
          intent: whole ? { kind: 'compile_episode' } : { kind: 'fill_gaps', targetIds: targets.map(shot => shot.id) },
          title: label(context.locale, 'Compile shots', '编译镜头'),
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
        return { status: compiled ? 'succeeded' : 'failed',
          summary: `${compiled} of ${overview.shots.length} shots are compiled.${result.plan?.blocked ? ` ${result.plan.blocked} have blocked references.` : ''}${result.plan?.failed ? ` ${result.plan.failed} could not be compiled.` : ''}${unboundNote}${warnings ? ` ${warnings} non-blocking compiler warning${warnings === 1 ? '' : 's'} were recorded.` : ''}${left}`,
          ...(warnings ? { data: { warningCount: warnings, ...(result.plan?.warningDetails?.length ? { warnings: result.plan.warningDetails } : {}) } } : {}),
          artifacts: [{ pack: PACK, kind: 'shots', label: label(context.locale, 'Shots', '镜头') }] }
      },
      cancel,
    }),
  ]
}
