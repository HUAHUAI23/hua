import { editingFactsText } from '@mina/contracts/modules/production/editing-facts'
import { readOverview } from './overview'
import { verifyProductionDelivery } from './delivery'
import { AgentGenerationSetupSchema } from '@mina/contracts/modules/agent/generation-profile'
import type { MinaLocale } from '@mina/i18n'

import { HttpError } from '../../../lib/http/http-error'

import { dependencyLines, type AgentTool, type CapabilityPack, type SessionRef } from '../../agent-kernel/public/capability'
import { ARTIFACT_KINDS, renderProductionFacts } from './facts'
import { catalogueParts, reviewSubjects } from './review-subjects'
import { awaitsVisualChoice, currentSubject, panelVisualNeeds, parseSubject, pictureReview, VISUAL_DECISION, visualFacts, visualInputs, visualIssue } from './visual-inputs'
import { visualTools } from './tools/visuals'
import { observationAffectsShots } from './shot-observations'
import { JOB_KINDS, withoutCompiledPrompts, type ProductionPorts, type ProductionWorkspace } from './ports'
import { authoringTools } from './tools/authoring'
import { generationTools } from './tools/generation'
import { readTools } from './tools/read'
import { referenceTools } from './tools/reference'
import { assetEditTools } from './tools/asset-edit'
import { reviewTools } from './tools/review'

/**
 * What holds for every agent that makes video with this pack: the artifacts, how they depend on
 * each other and what changing one means for the others. Written as facts and standards, never
 * as a sequence of steps, so an agent can enter anywhere the person's material allows. The list
 * of dependencies below it is generated from the tools' own declarations.
 */
const note: Record<MinaLocale, (dependencies: string) => string> = {
  en: dependencies => `## Video production

The script records the video's content. Style describes the shared visual treatment. Assets identify people, places and objects and their visible states. The storyboard describes shots with stable ids. A shot is one generation unit and can include several compositions. A compiled shot contains a prompt, references and generation settings. Only rendered takes contain video. The final cut is a separate artifact.

Tool dependencies and review points
${dependencies}

Production facts
- Style needs a script. Asset extraction and revision need both script and style. A job in progress has no new result yet. In review modes, an input has authority only for its accepted version. A work review accepts only that version. The person confirms each image or video batch separately. Accepting an advanced edit finalizes it. Finalization and export are distinct.
- A change count counts edits. An asset can have several states and a state can have several views. Each item of the named image plan is planned, blocked or failed. A partial plan can contain useful items. The generation card shows the eligible items. Planning itself renders nothing.
- Visual gaps are facts about specific states and views. Their effect depends on the intended work. Material trade-offs belong to the person (decide_visual_inputs). A choice to proceed without a picture does not supply it or authorize a render. An independent call leaves future decisions open. An uploaded file has no binding until its use and target are clear.
- The model sees supplied files only through their attachment handles. An attached image bound to a state records the person's visual source. An edit uses its explicitly selected pictures and has its own plan id. A generated candidate awaiting adoption has no authority to replace a person's main image.
- A reference analysis describes the source within the coverage actually observed. The person's request defines the scope of resemblance, replacements and omissions. Reference facts and the person's requirements have different provenance. Sending clips or personal images to a provider is subject to the person's permissions. Real-person mode is a setting only the person switches. Removing references to evade a refusal is outside the authorization.
- Shared images carry identity cues. When opposite viewpoints use the same background image, features of the same wall can appear behind both subjects. The effect depends on the established space.
- Each shot binds what was available when compiled. A missing or substituted reference, an unread block and a changed input have different consequences. The currently bound image can predate the description. Recompilation updates the prompt and references and leaves the storyboard unchanged. A hand-edited prompt is protected unless its replacement was authorized.
- set_frame and set_target_length record settings. A target duration alone implies neither a required sum nor a shot count. Generation limits apply per unit. The actual duration and the effect of a difference are separate facts. A review of an earlier version is not evidence for changing it.
- Rendering can incur costs. Only the current offer and accepted receipts establish availability, submission and settlement. No execution or panel route can be inferred from a tool name. Missing execution access, missing input, partial planning and provider errors are distinct.
- watch reports observations. review_shots is a review round against the request and available evidence. An unobserved result has no review evidence. Review permissions and limits apply. When the person ends review or the limit is reached, further changes and generation stop. Remaining differences are disclosed in delivery. A difference from an intermediate draft alone does not establish a violation of the person's goal.`,
  'zh-Hans': dependencies => `## 视频制作

文案记录内容，风格描述共用的视觉表现，资产记录人物、地点、物品及其可见状态。分镜表由带稳定标识的镜头组成。一镜对应一次生成，可以包含多个构图。编译结果包含提示词、引用和生成设置。镜头视频来自实际渲染。成片是独立的交付物。

工具依赖与审阅节点
${dependencies}

制作事实
- 风格依赖文案。抽取和修订资产依赖文案与风格。上游作业尚在运行时，新结果还不可用。需要审阅的输入只有相应版本通过后才能使用。生成图片和视频逐批单独确认。高级剪辑通过后即定稿。定稿与导出是两个不同结果。
- 变更数记录编辑操作。一个资产可有多个状态，每个状态可有多个视角。参考图计划逐项记录已规划、受阻或失败。部分失败时仍可能有可用项。生成卡显示本批实际可执行的范围。规划本身不生成图片。
- 视觉依据的缺口对应具体状态和视图，实际影响取决于当前工作。实质影响由用户取舍（decide_visual_inputs）。接受缺图继续后，图片仍然缺失，也没有生成授权。与缺口无关的操作不改变后续取舍。上传图片的用途和对应对象明确后才有绑定依据。
- 写作工具只能看到通过附件标识传入的文件。绑定到资产状态的用户图片是用户提供的视觉依据。改图使用指定的图片并产生独立计划。待采纳候选没有替换用户主图的授权。
- 参考片解析只描述已观察到的原片内容。沿用、替换与舍弃的范围由用户的委托决定。参考所见与用户要求的出处不同。向供应商发送片段或个人图片受用户授权约束。真人模式只能由用户切换。删除引用来绕过拒绝超出了授权范围。
- 共用参考图会携带相同的识别线索。空间中相反方向的视点共用同一张背景图时，两人身后可能出现同一面墙的特征。实际影响取决于已经建立的空间关系。
- 每镜绑定编译时可用的输入。引用缺失、引用替换、分镜块无法读取和输入已变化的后果不同。当前绑定图片可能早于描述版本。重新编译更新视频提示词和引用，分镜表保持原样。用户手改的提示词受保护，替换需要授权。
- set_frame 和 set_target_length 记录设置。目标时长本身不限定合计必须相等，也不规定镜头数。生成时长限制作用于每次生成。时长差值与差值对作品的影响是两个判断。已有审阅记录本身不构成修改要求。
- 实际生成可能产生费用。工具可用性、提交情况与结算以当前声明和执行回执为准。工具名不能证明存在可用的执行入口或面板入口。执行未开放、缺少输入、规划不完整和供应商错误是不同的事实。
- watch 记录观察。review_shots 是依据需求和可用证据进行的一轮审核。没有观察的结果缺少审核依据。审核受用户授权和轮数限制约束。用户结束审核或达到上限后停止进一步修改和生成，交付时说明遗留差异。偏离中间稿本身不能证明违背用户目标。`,
}

const editMode: Record<MinaLocale, { simple: string; advanced: string }> = {
  en: {
    simple: 'Simple editing joins the current takes in storyboard order. It does not use an advanced edit table.',
    advanced: 'Advanced editing uses a versioned edit table. Available takes may include earlier renders. Observations establish what each range actually shows. Every used range needs viewing evidence. Manual selections and edits belong to the person. A new take does not replace them. Saving uses baseVersion. Export uses the finalized revision. A content change invalidates that finalization. The exported result has its own viewing evidence.',
  },
  'zh-Hans': {
    simple: '简单剪辑按分镜顺序拼接当前视频，不使用高级剪辑表。',
    advanced: '高级剪辑使用带版本的剪辑表。可用素材可能包含早先生成的版本。每段实际呈现的内容以观察为准。使用的区间需要看片记录。用户的选择和手改内容归用户决定。新生成的视频不会自动替换这些内容。保存以 baseVersion 为依据。导出使用已定稿版本，内容变化会使原定稿失效。导出结果有独立的看片记录。',
  },
}

export const createVideoStudioPack = (ports: ProductionPorts): CapabilityPack => {
  const read = (session: SessionRef, workspace: ProductionWorkspace) => readOverview(ports.reader, session, workspace)
  const tools: AgentTool[] = [...readTools(ports), ...visualTools(ports), ...referenceTools(ports), ...authoringTools(ports), ...generationTools(ports), ...assetEditTools(ports), ...reviewTools(ports)]
  return {
    name: 'video-studio', key: 'production',
    tools,
    domainNote: (locale, settings, offered) => note[locale](dependencyLines(tools.filter(tool => !tool.personOnly && (offered ? offered.has(tool.name) : !tool.when || tool.when(settings ?? {})))).join('\n'))
      + (settings?.editing === 'advanced' ? `\n${editingFactsText(locale)}\n${editMode[locale].advanced}` : `\n${editMode[locale].simple}`),
    workspace: {
      provision: (session, setup) => {
        const parsed = setup === undefined ? undefined : AgentGenerationSetupSchema.safeParse(setup)
        if (parsed && !parsed.success) throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'The generation settings for this session are not valid.', messageKey: 'api_error_validation_failed' })
        return ports.workspaces.provision(session, parsed?.data)
      },
      dispose: (reference, session) => ports.workspaces.dispose(reference as ProductionWorkspace, session),
    },
    facts: {
      read: async (reference, input) => {
        const view = reference ? await read(input.session, reference as ProductionWorkspace) : undefined
        if (!view) return renderProductionFacts(undefined)
        const pictures = pictureReview(view, input.session)
        const visuals = visualInputs(view, input.session)
        const facts = renderProductionFacts(view, visualFacts(visuals, view.shots, pictures.remaining, input.session.autonomy !== 'auto'))
        const subjects = reviewSubjects(view, input.session.locale)
        facts.reviewSubjects = subjects
        if (subjects.images && pictures.remaining.size) subjects.images.refs = [...pictures.remaining].slice(0, 30)
        facts.reviewParts = { assets: catalogueParts(view), images: pictures.parts }
        if (pictures.parts.length && !pictures.remaining.size) facts.reviewedInputs = ['images']
        facts.questionCurrent = (tool, subject) => tool !== VISUAL_DECISION || currentSubject(visuals, parseSubject(subject))
        facts.awaitsInput = (tool, args, question, details) => awaitsVisualChoice(visuals, view, tool, args, question, details)
        facts.inputIssue = (tool, args) => visualIssue(visuals, view, tool, args)
        facts.observationAffects = (tool, args, refs, review) => observationAffectsShots(view, tool, args, refs, review)
        if (input.session.settings?.editing !== 'advanced' || view.edit?.state === 'finalized' && view.edit.finalizedBy === 'person') {
          subjects.edit = undefined
        }
        return facts
      },
    },
    view: async (reference, session) => {
      const workspace = reference as ProductionWorkspace
      const current = await read(session, workspace)
      const visuals = visualInputs(current, session)
      const overview = withoutCompiledPrompts(current)
      return { workspace, overview: { ...overview,
        shots: overview.shots.map(shot => ({ ...shot, ...panelVisualNeeds(visuals, overview, shot) })),
      } }
    },
    verifyCompletion: async (reference, session, input) => {
      const overview = reference ? await read(session, reference as ProductionWorkspace) : undefined
      const kind = ARTIFACT_KINDS.find(candidate => input.artifactRef === `production:${candidate}`)
      if (!kind) return { valid: false, reason: 'Expected production:kind.' }
      return verifyProductionDelivery(ports.reader, overview, session, input.declared ?? { pack: 'production', kind })
    },
    completionNotes: async (reference, session, metrics, accepted) => {
      if (!reference) return []
      const view = await read(session, reference as ProductionWorkspace)
      if (!view) return []
      const zh = session.locale === 'zh-Hans'
      const notes: string[] = []
      const pending = visualInputs(view, session).filter(item => item.decisions.some(choice => choice.decision !== 'ignore'))
      if (pending.length) notes.push(zh ? `用户要求补充、尚未绑定的参考图有 ${pending.length} 项（${pending.slice(0, 20).map(item => item.label).join('、')}）。`
        : `${pending.length} requested visual inputs remain unbound (${pending.slice(0, 20).map(item => item.label).join(', ')}).`)
      const subjects = reviewSubjects(view, session.locale)
      const reviewed = Object.entries(subjects).flatMap(([key, subject]) => subject && (accepted?.(key, subject)
        || key === 'edit' && view.edit?.state === 'finalized' && view.edit.finalizedBy === 'person')
        ? [subject.label ?? key] : [])
      if (reviewed.length) notes.push(zh ? `用户已确认当前版本的${reviewed.join('、')}。` : `Current versions accepted by the user — ${reviewed.join(', ')}.`)
      const rendered = view.shots.filter(shot => shot.videoMediaObjectId)
      if (!rendered.length && !view.finalCut?.mediaObjectId) return notes
      if (rendered.length) {
        const ids = await ports.editing?.receivedMedia?.(session, rendered.map(shot => shot.videoMediaObjectId!)).catch(() => undefined)
        if (ids) {
          const seen = new Set(ids)
          const indexes = rendered.filter(s => seen.has(s.videoMediaObjectId!)).map(s => '#' + s.index)
          const range = indexes.length ? ' (' + indexes.slice(0, 40).join(', ') + (indexes.length > 40 ? '…' : '') + ')' : ''
          notes.push(zh ? `Agent 已收到当前 ${indexes.length}/${rendered.length} 个镜头视频的观察结果${range}。` :
            `The agent received observations for ${indexes.length}/${rendered.length} current shot videos${range}.`)
        } else notes.push(zh ? '无法核实 Agent 看过哪些镜头。' : 'Shot observation coverage is unknown.')
      }
      if (view.finalCut?.mediaObjectId) notes.push(view.finalCut.viewed
        ? zh ? 'Agent 已收到成片的观察结果。' : 'The agent received observations for the final cut.'
        : zh ? '没有成片观察记录。' : 'No recorded observations for the final cut.')
      notes.push(zh ? '观察记录只覆盖实际查看的素材和区间，无法据此确认全片声音与对白。' :
        'Observation receipts cover the material and ranges viewed. They do not establish that audio and dialogue were checked throughout.')
      const rounds = metrics.reviewRoundCount ?? 0
      const stopped = Boolean((metrics as { reviewStopped?: number }).reviewStopped)
      notes.push(zh ? `本次任务的专项审核为 ${rounds} 轮${stopped ? '，用户已结束审核' : ''}。` :
        `Dedicated review rounds for this objective — ${rounds}.${stopped ? ' The user ended review.' : ''}`)
      return notes
    },
    artifactKind: async (reference, session, id) => {
      const overview = reference ? await read(session, reference as ProductionWorkspace) : undefined
      if (!overview) return undefined
      if (overview.finalCut && (overview.finalCut.id === id || overview.finalCut.mediaObjectId === id)) return 'final'
      if (overview.script?.id === id) return 'script'
      if (overview.storyboard?.id === id) return 'storyboard'
      if (overview.reference?.id === id) return 'reference'
      if (overview.shots.some(shot => shot.id === id || shot.videoMediaObjectId === id)) return 'shots'
      if (overview.assets.some(asset => asset.ref === id || asset.states.some(state => state.ref === id))) return 'assets'
      return undefined
    },
    artifacts: ARTIFACT_KINDS.map(kind => ({ kind, titleMessageKey: `agent_production_artifact_${kind}`, panel: `production.${kind}` })),
    probes: {
      [JOB_KINDS.chain]: (refId, session) => ports.chains.status(session, refId),
      [JOB_KINDS.run]: (refId, session) => ports.canvas.runStatus(session, refId),
      [JOB_KINDS.composition]: refId => ports.compose.status(refId),
      [JOB_KINDS.imageSync]: async (refId, session) => ports.canvas.imageSyncStatus ? ports.canvas.imageSyncStatus(session, refId) : 'succeeded',
    },
    successors: {
      [JOB_KINDS.chain]: (refId, session) => ports.chains.retry(session, refId),
    },
  }
}
