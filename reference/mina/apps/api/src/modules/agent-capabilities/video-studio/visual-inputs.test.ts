import { describe, expect, test } from 'bun:test'

import type { PackState, PersonInput, ToolContext } from '../../agent-kernel/public/capability'
import { createVideoStudioPack } from './pack'
import type { ProductionPorts, WorkspaceOverview } from './ports'
import { currentSubject, panelVisualNeeds, parseSubject, pictureReview, recordAdoption, recordChoice, subjectFor, visualInputs, visualIssue, VISUAL_DECISION } from './visual-inputs'

const wedding = (): WorkspaceOverview => ({
  script: { id: 's', version: 1, characters: 10, updatedAt: 'now' }, style: { version: 1 },
  storyboard: { id: 'b', version: 1, updatedAt: 'now' },
  imagePlan: { planId: 'plan_1', total: 7, ready: 7, failed: 0, blocked: 0, issues: [], canRetry: false },
  assets: ['groom', 'bride', 'ring', 'hall', 'flowers', 'cake', 'car'].map(name => ({
    name, ref: 'asset_' + name, type: 'prop', states: [{ ref: name, title: 'base', images: 0, isDefault: true,
      views: [{ key: 'front', anchor: true, revision: name + '1', phase: 'planned' }] }],
  })),
  shots: [
    { id: 'first', index: 1, title: 'Ring', refs: ['asset_ring'], target: 'n1', status: 'ready', bound: [{ ref: 'ring', media: 'none' }] },
    { id: 'second', index: 2, title: 'Couple', refs: ['groom', 'bride'], target: 'n2', status: 'ready' },
    { id: 'third', index: 3, title: 'Cake', continues: { shot: 'first' }, refs: ['cake'], target: 'n3', status: 'ready' },
  ],
})

function fixture() {
  let state: PackState = {}
  let input: PersonInput = { id: 'u1', text: '忽略婚戒，先做分镜', images: [] }
  const view = wedding()
  const writes: string[] = []
  const context: ToolContext = {
    sessionId: 'session', userId: 'user', accountId: 'a', callId: 'call1', idempotencyKey: 'k',
    locale: 'zh-Hans', autonomy: 'checkpoint', objectiveId: 'one', packState: () => state,
    updatePackState: async f => { state = JSON.parse(JSON.stringify(f(state))) },
    existingWorkspace: () => ({}), workspace: async () => ({}), latestInput: async () => input,
    attachment: async handle => ({ kind: 'image', name: 'File', ref: handle }),
  }
  const ports = {
    reader: { overview: async () => view },
    assets: { useImage: async (_session: unknown, _workspace: unknown, args: { asset: string }) => {
      writes.push(args.asset)
      return { assetRef: 'asset_' + args.asset, assetName: args.asset, stateRef: args.asset, selection: 'v1', created: false }
    } },
  } as unknown as ProductionPorts
  const pack = createVideoStudioPack(ports)
  const tool = (name: string) => pack.tools.find(item => item.name === name)!
  const decide = tool(VISUAL_DECISION)
  const ask = async (refs = ['asset_ring', 'ring'], scope = 'storyboard') => {
    const result = await decide.execute(context, { refs, action: 'ask', question: '缺少参考图，外观可能变化。如何处理？', scope })
    if (result.status !== 'ask' || !result.subject) throw new Error(JSON.stringify(result))
    return { ...result, subject: result.subject }
  }
  return { context, view, pack, decide, tool, ask, writes,
    reply: (value: PersonInput) => { input = value },
    facts: () => pack.facts!.read({}, { session: context }) }
}

describe('visual dependencies and scoped choices', () => {
  test('seven planned inputs, zero pictures. An independent action does not make any picture ready', async () => {
    const h = fixture()
    const facts = await h.facts()
    expect(facts.text).toContain('0/7 bound')
    expect(facts.text).toContain('ring planned shots 1')
    expect(facts.inputIssue!('write_storyboard', {})).toContain('ring')
    expect(facts.inputIssue!('write_storyboard', { visualImpact: 'independent' })).toBeUndefined()
    expect(facts.inputIssue!('compile_shots', { shots: ['first'] })).not.toContain('bride')
    expect(facts.inputIssue!('generate_shot_videos', { shots: ['third'] })).toContain('ring')
    expect(facts.inputIssue!('generate_shot_videos', { shots: ['third'] })).not.toContain('groom')
    expect(facts.inputIssue!('set_style', {})).toBeUndefined()
    expect(facts.reviewSubjects?.images).toBeUndefined()
  })

  test('a pending upload replacement also protects an existing binding and leaves unrelated shots alone', async () => {
    const h = fixture()
    h.view.assets[2]!.states[0]!.views![0]!.bound = 'old'
    const pending = (await h.facts()).awaitsInput!
    const args = { attachment: 'file', asset: 'asset_ring' }
    const q = await h.tool('use_attached_image').execute(h.context, args)
    if (q.status !== 'ask') throw new Error('Missing target clarification')
    for (const details of [args, { subject: q.subject }]) {
      expect(pending('compile_shots', { shots: ['first'] }, 'use_attached_image', details)).toBe(true)
      expect(pending('compile_shots', { shots: ['second'] }, 'use_attached_image', details)).toBe(false)
      expect(pending('generate_shot_videos', { shots: ['third'] }, 'use_attached_image', details)).toBe(true)
      expect(pending('generate_asset_images', { only: ['bride'] }, 'use_attached_image', details)).toBe(false)
    }
    expect(pending('write_storyboard', { visualImpact: 'independent' }, VISUAL_DECISION,
      { action: 'generate', refs: ['bride'], scope: 'objective' })).toBe(true)
  })

  test('buttons and full text have the same limited effect; cancellation, questions and partial words are not proof', async () => {
    const h = fixture()
    const question = await h.ask()
    expect(question.options.find(item => item.id === 'upload')?.action).toBe('attach_image')
    const subject = parseSubject(question.subject)!
    expect(subject.targets).toEqual([{ ref: 'ring', revision: 'ring1' }])
    const button = await h.decide.onAnswer!(h.context, { optionId: 'ignore', subject: question.subject, gateId: 'g', callId: 'call1' }, {} as never)
    expect(button).toBeTruthy()
    const reply = { id: 'm', images: [], question: { id: 'g', subject: question.subject, tool: VISUAL_DECISION } }
    const args = { action: 'ignore', refs: ['ring'], scope: 'storyboard', quote: '忽略' }
    for (const text of ['不要忽略婚戒', '忽略会怎样？', '暂不生成', '']) {
      h.reply({ ...reply, text })
      expect(await h.decide.execute(h.context, args)).toMatchObject({ status: 'error' })
    }
    h.reply({ ...reply, text: '忽略' })
    expect(await h.decide.execute(h.context, { ...args, refs: ['bride'] })).toMatchObject({ status: 'error' })
    expect(await h.decide.execute(h.context, { ...args, scope: 'objective' })).toMatchObject({ status: 'error' })
    expect(await h.decide.execute(h.context, args)).toMatchObject({ status: 'ok' })
    for (const session of [h.context, { ...h.context, packState: () => button || {} }]) {
      const inputs = visualInputs(h.view, session)
      expect(visualIssue(inputs, h.view, 'write_storyboard', { shots: ['first'] })).toBeUndefined()
      expect(visualIssue(inputs, h.view, 'write_storyboard', { shots: ['second'] })).toContain('bride')
      expect(visualIssue(inputs, h.view, 'compile_shots', { shots: ['first'] })).toContain('ring')
      expect(visualIssue(inputs, h.view, 'generate_shot_videos', { shots: ['first'] })).toContain('ring')
    }
    expect((await h.facts()).text).toContain('storyboard=ignore')
    expect((await h.facts()).text).toContain('0/7 bound')
    expect(await h.decide.execute(h.context, { ...args, action: 'ask', question: '再次提问' })).toMatchObject({ status: 'error' })
    expect(h.writes).toEqual([])
  })

  test('an unused view never blocks compiling a shot, an explicit request is still honored', async () => {
    const h = fixture()
    const views = h.view.assets[2]!.states[0]!.views!
    views[0]!.bound = 'ring-primary'
    views.push({ key: 'side', anchor: false, revision: 'v1' })
    h.view.shots[0]!.visualRefs = ['ring#side']
    const output = await h.tool('read_workspace').execute(h.context, { section: 'assets' })
    expect(JSON.stringify(output)).not.toContain('ring#side')
    expect(JSON.stringify(output)).toContain('bride')
    const inputs = visualInputs(h.view, h.context)
    expect(visualIssue(inputs, h.view, 'compile_shots', { shots: ['first'] })).toBeUndefined()
    const state = recordChoice({}, h.context, subjectFor(inputs, ['ring#side'], 'objective')!, 'generate', { gate: 'g' })
    const requested = visualInputs(h.view, { ...h.context, packState: () => state })
    expect(visualIssue(requested, h.view, 'compile_shots', { shots: ['first'] })).toContain('ring#side')
  })

  test('changed objectives and individual view revisions invalidate only applicable choices', async () => {
    const h = fixture()
    h.view.assets[2]!.states[0]!.views!.push({ key: 'side', anchor: false, revision: 'side1' })
    const inputs = visualInputs(h.view, h.context)
    const subject = subjectFor(inputs, ['ring', 'bride', 'ring#side'], 'objective')!
    const saved = recordChoice({}, h.context, subject, 'ignore', { gate: 'g' })
    const session = { ...h.context, packState: () => saved }
    expect(visualInputs(h.view, session).filter(item => item.decisions.length)).toHaveLength(3)
    expect(visualInputs(h.view, { ...session, objectiveId: 'two' }).some(item => item.decisions.length)).toBe(false)
    expect(visualInputs(h.view, { ...session, objectiveKey: 'changed' }).some(item => item.decisions.length)).toBe(false)
    h.view.assets[2]!.states[0]!.views![1]!.revision = 'side2'
    const changed = visualInputs(h.view, session)
    expect(currentSubject(changed, subject)).toBe(false)
    expect(changed.filter(item => item.decisions.length).map(item => item.ref)).toEqual(['bride', 'ring'])
    expect((await h.facts()).questionCurrent!(VISUAL_DECISION, JSON.stringify(subject))).toBe(false)
  })

  test('panel and tool use the same scoped visual choices including an earlier shot brought by a continuation', async () => {
    const h = fixture()
    const inputs = visualInputs(h.view, h.context)
    const step = subjectFor(inputs, ['asset_ring'], 'compile')!
    const saved = recordChoice({}, h.context, step, 'ignore', { gate: 'compile' })
    const next = recordChoice(saved, h.context, { ...step, scope: 'video' }, 'upload', { message: 'm' })
    const visuals = visualInputs(h.view, { ...h.context, packState: () => next })
    expect(panelVisualNeeds(visuals, h.view, h.view.shots[0]!)).toEqual({ videoGaps: ['ring'], waitingVideoImages: ['ring'] })
    expect(panelVisualNeeds(visuals, h.view, h.view.shots[2]!)).toEqual({
      visualGaps: ['cake'], videoGaps: ['ring', 'cake'], waitingVideoImages: ['ring'],
    })
    expect(visualIssue(visuals, h.view, 'generate_shot_videos', { shots: ['third'], visualImpact: 'independent' })).toContain('ring (upload)')
    h.view.shots[0]!.videoMediaObjectId = 'prior'
    expect(panelVisualNeeds(visuals, h.view, h.view.shots[2]!)).toEqual({ visualGaps: ['cake'], videoGaps: ['cake'] })
  })

  test('delivery of existing work respects only explicit outstanding requests in the declared scope', async () => {
    const h = fixture()
    const verify = (kind: string, id?: string) => h.pack.verifyCompletion!({}, h.context,
      { goal: 'wedding', artifactRef: 'production:' + kind, declared: { pack: 'production', kind, ...(id ? { id } : {}) } })
    expect((await verify('storyboard')).valid).toBe(true)
    const text = '婚戒的图等我传了再做视频，男女主需要补图。'
    h.reply({ id: 'request', text, images: [] })
    await h.decide.execute(h.context, { action: 'upload', refs: ['ring'], scope: 'video', quote: text })
    h.view.shots[0]!.videoMediaObjectId = 'take1'
    h.view.shots[1]!.videoMediaObjectId = 'take2'
    h.view.finalCut = { id: 'cut', clips: 1, clipMedia: ['take2'], status: 'succeeded', mediaObjectId: 'export', createdAt: 'now' }
    expect((await verify('storyboard')).valid).toBe(true)
    expect((await verify('shots', 'first')).reason).toContain('ring')
    expect((await verify('shots', 'take2')).valid).toBe(true)
    expect((await verify('final')).valid).toBe(true)
    await h.decide.execute(h.context, { action: 'generate', refs: ['bride', 'groom'], scope: 'objective', quote: text })
    expect((await verify('storyboard')).reason).toContain('bride')
    expect((await verify('final')).reason).toContain('groom')
    expect((await verify('script')).valid).toBe(true)
    expect((await verify('assets')).valid).toBe(true)
    h.reply({ id: 'change', text: '男女主都忽略', images: [] })
    await h.decide.execute(h.context, { action: 'ignore', refs: ['bride', 'groom'], scope: 'objective', quote: '男女主都忽略' })
    expect((await verify('storyboard')).valid).toBe(true)
    expect((await verify('final')).valid).toBe(true)
  })

  test('upload waits for a real message; requesting AI pictures or upload is not permission to ignore, render or spend', async () => {
    const h = fixture()
    h.reply({ id: 'request', text: '我来上传', images: [] })
    const waiting = await h.decide.execute(h.context, { action: 'upload', refs: ['bride'], scope: 'objective', quote: '我来上传' })
    expect(waiting).toMatchObject({ status: 'ask', options: [{ action: 'attach_image' }] })
    const facts = await h.facts()
    expect(facts.inputIssue!('compile_shots', { shots: ['second'], visualImpact: 'independent' })).toContain('bride (upload)')
    expect(facts.inputIssue!('compile_shots', { shots: ['first'], visualImpact: 'independent' })).toBeUndefined()
    const q = await h.ask(['groom'], 'objective')
    const decision = await h.decide.onAnswer!(h.context, { optionId: 'generate', gateId: 'gg', subject: q.subject, callId: 'c' }, {} as never)
    const selected = visualInputs(h.view, { ...h.context, packState: () => decision || {} })
    expect(visualIssue(selected, h.view, 'write_storyboard', { visualImpact: 'independent' })).toContain('groom (generate)')
    expect(h.tool('generate_asset_images').generation).toBe('image')
    expect(h.writes).toEqual([])
  })
})

describe('using pictures supplied by the person', () => {
  const bind = (view: WorkspaceOverview, i: number) => {
    const state = view.assets[i]!.states[0]!
    const ref = 'photo_' + state.ref
    Object.assign(state, { images: 1, supplied: true, bound: ref, selection: 'v1', pictures: [{ ref, hash: 'picture_' + ref }] })
    state.views![0]!.bound = ref
    return state
  }

  test('a text reply clarifies an earlier attachment only for the exact question, image and asset version', async () => {
    const h = fixture()
    const use = h.tool('use_attached_image')
    const args = { attachment: 'm:0', asset: 'ring' }
    h.reply({ id: 'm', text: '', images: ['m:0'] })
    const q = await use.execute(h.context, args)
    if (q.status !== 'ask' || !q.subject) throw new Error('Missing adoption question')
    const useQuote = '是的，作为婚戒主图'
    h.reply({ id: 'reply', text: useQuote, images: [], question: { id: 'g', tool: 'use_attached_image', subject: q.subject } })
    expect(await use.execute(h.context, { ...args, useQuote, asset: 'car' })).toMatchObject({ status: 'ask' })
    expect(await use.execute(h.context, { ...args, useQuote, attachment: 'm:1' })).toMatchObject({ status: 'ask' })
    h.view.assets[2]!.mediaDigest = 'changed'
    expect(await use.execute(h.context, { ...args, useQuote })).toMatchObject({ status: 'ask' })
    delete h.view.assets[2]!.mediaDigest
    expect(h.writes).toEqual([])
    expect(await use.execute(h.context, { ...args, useQuote })).toMatchObject({ status: 'ok' })
    expect(h.writes).toEqual(['ring'])
    bind(h.view, 2)
    const workspace = await h.tool('read_workspace').execute(h.context, {})
    expect(JSON.stringify(workspace)).not.toContain('picture_photo_ring')
    expect(JSON.stringify(workspace)).not.toContain('ring1')
  })

  test('an attachment alone cannot overwrite a primary. Adopting two pictures leaves exactly five to review', async () => {
    const h = fixture()
    const use = h.tool('use_attached_image')
    h.reply({ id: 'm', text: '', images: ['m:0', 'm:1'] })
    expect(await use.execute(h.context, { attachment: 'm:0', asset: 'groom' })).toMatchObject({ status: 'ask' })
    expect(h.writes).toEqual([])
    const text = '第一张用作男主主图，第二张用作女主主图，其他五张补图。'
    h.reply({ id: 'm', text, images: ['m:0', 'm:1'] })
    expect(await use.execute(h.context, { attachment: 'old:0', asset: 'groom', useQuote: text })).toMatchObject({ status: 'ask' })
    for (const [i, asset] of ['groom', 'bride'].entries()) {
      expect(await use.execute(h.context, { attachment: 'm:' + i, asset, useQuote: text })).toMatchObject({ status: 'ok' })
      bind(h.view, i)
    }
    expect(h.writes).toEqual(['groom', 'bride'])
    const partial = await h.facts()
    expect(partial.reviewedInputs).toEqual(['images'])
    expect(partial.reviewedInputs).not.toContain('assets')
    expect(partial.text).toContain('2/7 bound')
    for (let i = 2; i < 7; i++) bind(h.view, i)
    const mixed = await h.facts()
    expect(mixed.reviewedInputs).toBeUndefined()
    expect(mixed.reviewSubjects?.images?.refs).toEqual(['ring', 'hall', 'flowers', 'cake', 'car'])
    expect(mixed.inputIssue!('write_storyboard', {})).toBeUndefined()
  })

  test('an earlier adoption is only evidence for that exact binding. Other accepted images keep their acceptance', () => {
    const h = fixture()
    const bride = bind(h.view, 1)
    const old = pictureReview(h.view, h.context).parts
    const groom = bind(h.view, 0)
    const data = recordAdoption({}, { ref: groom.ref, message: 'person', attachment: 'u:0', selection: 'v1' })
    const session = { ...h.context, packState: () => data, acceptedParts: () => old }
    expect(pictureReview(h.view, session).remaining.size).toBe(0)
    groom.selection = 'v2'
    expect([...pictureReview(h.view, session).remaining]).toEqual(['groom'])
    groom.selection = 'v1'
    bride.candidates = 1
    expect([...pictureReview(h.view, session).remaining]).toEqual(['bride'])
  })

  test('retaining a previously chosen picture does not prompt a second time, but a different new picture is still unreviewed', () => {
    const h = fixture()
    const state = bind(h.view, 0)
    const previous = recordAdoption({}, { ref: 'groom', message: 'm1', attachment: 'm1:0', selection: 'v1', picture: 'picture_photo_groom' })
    const next = recordAdoption(previous, { ref: 'groom', gate: 'g', attachment: 'm2:0', selection: 'v2', picture: 'newphoto' })
    Object.assign(state, { bound: 'chosen', images: 2, selection: 'v2' })
    state.pictures!.push({ ref: 'chosen', hash: 'newphoto' })
    const session = { ...h.context, packState: () => next }
    expect(pictureReview(h.view, session).remaining.size).toBe(0)
    state.pictures!.push({ ref: 'third', hash: 'unseen' })
    expect([...pictureReview(h.view, session).remaining]).toEqual(['groom'])
  })

  test('a planned image being attached stays missing and cannot create a second generation request', async () => {
    const h = fixture()
    const old = await h.facts()
    h.view.assets[2]!.states[0]!.views![0]!.phase = 'syncing'
    const now = await h.facts()
    expect(now.text).toContain('ring syncing')
    expect(now.text).toContain('0/7 bound')
    expect(now.fingerprint).not.toBe(old.fingerprint)
    expect(await h.decide.execute(h.context, { action: 'ask', refs: ['ring'], scope: 'objective', question: '补图？' }))
      .toMatchObject({ status: 'error' })
  })

  test('still running, failed and awaiting adoption stay distinct; upload is possible when generation is disabled', async () => {
    const h = fixture()
    h.view.assets[0]!.states[0]!.views![0]!.phase = 'running'
    h.view.assets[1]!.states[0]!.views![0]!.phase = 'failed'
    h.view.assets[2]!.states[0]!.candidates = 1
    h.context.offers = name => name !== 'generate_asset_images'
    const facts = await h.facts()
    expect(facts.text).toContain('groom running')
    expect(facts.text).toContain('bride failed')
    expect(facts.text).toContain('ring candidate')
    expect((await h.ask(['bride'])).options.map(option => option.id)).toEqual(['upload', 'ignore'])
    h.context.offers = () => false
    expect((await h.ask(['bride'])).options.map(option => option.id)).toEqual(['ignore'])
  })
})
