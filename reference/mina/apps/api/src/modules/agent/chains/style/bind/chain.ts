import { reviseStyleSelection } from './selection'
import { styleFields } from '../../../repositories/style-revision'
import type { ChainModule } from '../../../core/chain-module'
import { buildChainContext, requireChainScope } from '../../../core/context/chain-context'
import { assembleSystemForChain } from '../../../core/prompting/assemble-prompt'
import { styleBindPrompts as prompts } from './prompt'
import { configuredChainModelMessages, latestUserAttachmentContent, latestUserText, runLocale } from '../../../core/runtime/messages'
import { chainRunId, withStep } from '../../../core/runtime/step-events'
import { protocolOutputFailure, runProtocolCompletion, type ProtocolParser } from '../../../core/runtime/protocol-completion'
import { applyStyleBindPatch } from './patch'
import { referenceBriefFor } from '../../../core/context/reference-brief'
import { parseStyleBindPatch, parseStyleBindResult, type StyleBindPatch } from './schema'

const chainKey = 'style.bind' as const

const definition: ChainModule['definition'] = {
  contextNeeds: {
    attachments: true,
    generationProfile: false,
    history: true,
    storyAssets: false,
    styleProfile: true,
    reference: true,
  },
  descriptionMessageKey: 'agent_chain_style_bind_description',
  family: 'style',
  key: chainKey,
  resultKind: 'text',
  titleMessageKey: 'agent_chain_style_bind_title',
}

export const styleBindChain: ChainModule = {
  definition,
  prompts,
  createExecutor: (deps) => async (input) => {
    const context = await buildChainContext(deps, input, definition.contextNeeds)
    const scope = requireChainScope(context, chainKey)
    await deps.styleProfileService?.assertProductionReady(input.accountId, scope)
    const locale = runLocale(input)
    const system = await assembleSystemForChain(deps, input, chainKey, prompts)
    const currentStyle = context.styleProfile
    if (input.run?.runIntent?.mode === 'style_selection') return reviseStyleSelection(deps, input, currentStyle, scope)
    const historyMessages = await configuredChainModelMessages(deps, input, {
      chainKey,
      defaultHistoryEnabled: definition.contextNeeds.history,
      excludeLatestUser: true,
      includeAttachments: false,
    })
    const firstBatch = scope.type === 'project' && deps.scriptBatchReader
      ? await deps.scriptBatchReader.findFirstProjectScriptBatch({
          accountId: input.accountId,
          projectId: scope.id,
        })
      : undefined
    const scriptContext = firstBatch
      ? [
          locale === 'zh-Hans' ? `## 第一批规范化剧本（${firstBatch.label}）` : `## First normalized script batch (${firstBatch.label})`,
          firstBatch.content,
        ].join('\n')
      : undefined
    const referenceBrief = context.reference ? referenceBriefFor(context.reference, locale) : ''
    const userText = [
      scriptContext,
      referenceBrief || undefined,
      currentStyle
        ? `Current style profile:\n${JSON.stringify({
            image: currentStyle.image,
            referenceNotes: currentStyle.referenceNotes,
            summary: currentStyle.summary,
            video: currentStyle.video,
          }, null, 2)}`
        : undefined,
      `Style request:\n${latestUserText(input.history)}`,
    ].filter(Boolean).join('\n\n')
    const attachmentContent = await latestUserAttachmentContent(deps, input)
    // A first bind must produce a whole profile; a revision returns only
    // the fields it overwrites, and a complete profile is a valid one.
    const parse: ProtocolParser<StyleBindPatch> = currentStyle ? parseStyleBindPatch : parseStyleBindResult
    const completion = await runProtocolCompletion(deps, {
      data: { chainKey },
      input,
      stepId: 'style',
    }, {
      buildRepairPrompt: (raw, errors) => [
        userText,
        `Invalid output:\n${raw}`,
        `Parser errors:\n${errors.map((error) => `- ${error}`).join('\n')}`,
        'Rewrite the invalid output so it is exactly the JSON required by the output protocol. No commentary.',
      ].join('\n\n'),
      content: [{ type: 'text' as const, text: userText }, ...attachmentContent],
      historyMessages,
      parse,
      system,
    })
    if (!completion.value) {
      throw protocolOutputFailure(completion, 'The model did not return a valid style profile.',
        { chainKey, runId: chainRunId(input) })
    }

    const applied = applyStyleBindPatch(currentStyle, completion.value)
    if (!applied) {
      throw protocolOutputFailure({ errors: ['style: the result does not complete the style profile'] },
        'The model did not return a complete style profile.', { chainKey, runId: chainRunId(input) })
    }

    // A revision that overwrites nothing leaves the bound profile alone,
    // down to its updatedAt: nothing changed, so nothing was written.
    const saved = currentStyle && applied.changed.length === 0
      ? currentStyle
      : await withStep(input, 'style.persist', 'persist', { chainKey, fields: applied.changed.join(',') }, () =>
          deps.styleProfilesRepository.upsertByScope({
            accountId: input.accountId,
            expectedVersion: currentStyle?.version ?? (currentStyle ? 1 : 0),
            actor: 'ai',
            ...(input.run?.assistantMessageId ? { sourceMessageId: input.run.assistantMessageId } : {}),
            ...(input.run ? { ownership: { runId: input.run.id, attempt: input.run.attempt ?? 1 } } : {}),
            id: `style_profile_${crypto.randomUUID()}`,
            image: applied.profile.image,
            referenceNotes: applied.profile.referenceNotes,
            scope,
            sourceText: latestUserText(input.history),
            summary: applied.profile.summary,
            timestamp: new Date().toISOString(),
            video: applied.profile.video,
          }))
    if (saved !== currentStyle) {
      // The chain is the main writer of this document, so an open resource drawer or style stage
      // learns about a style.bind run from here or not at all.
      await deps.styleProfileEventPublisher?.publishChanged({
        accountId: input.accountId,
        scope,
        styleProfileId: saved.id,
      })
    }

    const beforeFields = currentStyle ? styleFields(currentStyle) : undefined
    const fields = styleFields(saved)
    const changed = (Object.keys(fields) as (keyof typeof fields)[]).filter(field => !beforeFields || fields[field] !== beforeFields[field])
    const labels = locale === 'zh-Hans' ? { summary: '整体风格', imagePrompt: '画面风格', imageNegative: '画面避用元素', videoPrompt: '镜头与动态', videoNegative: '动态避用元素', referenceNotes: '参考说明' }
      : { summary: 'Overall direction', imagePrompt: 'Image style', imageNegative: 'Image exclusions', videoPrompt: 'Motion and camera', videoNegative: 'Motion exclusions', referenceNotes: 'Reference notes' }
    return { status: 'sent', parts: [
      { type: 'text', text: locale === 'zh-Hans' ? changed.length ? `${currentStyle ? '已调整' : '已生成'}${changed.map(field => labels[field]).join('、')}。可以查看本次变更，或继续说明希望调整的地方。` : '本次讨论未产生风格变更。' : changed.length ? `${currentStyle ? 'Updated' : 'Created'} ${changed.map(field => labels[field]).join(', ')}. Review this change or continue refining the direction.` : 'This turn did not change the style.' },
      { type: 'style_change', profileId: saved.id, fromVersion: currentStyle?.version ?? (currentStyle ? 1 : 0), toVersion: saved.version ?? 1, changed },
    ] }
  },
}
