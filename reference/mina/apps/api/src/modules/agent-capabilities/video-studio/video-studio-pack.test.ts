import {shotExecution} from './tools/shot-execution'
import { describe, expect, test } from 'bun:test'

import type { AgentTool, ToolContext } from '../../agent-kernel/public/capability'
import { renderProductionFacts } from './facts'
import { createVideoStudioPack } from './pack'
import { FINAL_CUT_WAIT_MS, finalCutFailure } from './tools/generation'
import { JOB_KINDS, type ChainOutcome, type ProductionPorts, type ProductionWorkspace, type WorkspaceOverview } from './ports'

const workspace: ProductionWorkspace = { projectId: 'p', episodeId: 'e', workflowId: 'w' }
const baseOverview = (): WorkspaceOverview => ({
  script: { id: 'doc_s', version: 2, characters: 900, updatedAt: '2026-01-02T00:00:00.000Z' },
  storyboard: { id: 'doc_b', version: 1, updatedAt: '2026-01-01T00:00:00.000Z' },
  style: { version: 1 },
  assets: [{ ref: 'char-1', name: 'Lin', type: 'character', states: [{ ref: 'var_char-1-base', title: 'Base', images: 1 }, { ref: 'var_char-1-rain', title: 'Rain', images: 0 }] }],
  shots: [
    { id: 'sh_a', index: 1, title: 'Station', seconds: 3, target: 'n_a', status: 'succeeded', videoMediaObjectId: 'media_a' },
    { id: 'sh_b', index: 2, title: 'Close-up', seconds: 4, target: 'n_b', status: 'failed', error: 'blocked by the provider' },
    { id: 'sh_c', index: 3, title: 'End', seconds: 5, status: 'not_compiled' },
  ],
})

const createHarness = (overview: WorkspaceOverview = baseOverview()) => {
  const calls: Array<Record<string, unknown>> = []
  let outcome: ChainOutcome = { status: 'succeeded', text: 'done' }
  let bindings: Array<{ id?: string; runId?: string; ref: string; asset: string; state: string; status: string; reason?: string }> = []
  let videoSeconds: number | undefined = 30
  const ports: ProductionPorts = {
    workspaces: { provision: async () => workspace, dispose: async () => undefined, setTargetLength: async (_session, _workspace, seconds) => { calls.push({ op: 'target', seconds }) },
      setFrame: async (_session, _workspace, aspect) => { calls.push({ op: 'frame', aspect }) },
      setRealPersonMode: async (_session, _workspace, on) => { calls.push({ op: 'realPerson', on }) } },
    chains: {
      invoke: async (_session, _workspace, input) => { calls.push({ op: 'invoke', ...input }); return { runId: 'run_1' } },
      reconcile: async () => undefined,
      outcome: async () => outcome, status: async () => 'pending', retry: async () => undefined, cancel: async () => undefined,
    },
    reader: { overview: async () => overview, document: async (_session, _workspace, _kind, range) => ({ id: 'doc_s', version: range.version ?? 2, currentVersion: 2,
      text: range.version === 1 ? 'first' : 'abc', totalCharacters: range.version === 1 ? 5 : 3,
      ...(range.history ? { versions: [{ version: 2, by: 'person' as const, at: '2026-11-26T08:04:08.000Z' }, { version: 1, by: 'agent' as const, at: '2026-11-26T07:43:53.000Z' }] } : {}) }) },
    canvas: {
      placeAssetImages: async (_session, _workspace, input) => { calls.push({ op: 'place', ...input }); return { planId: input.planId, sectionId: 'sec', nodeIds: ['i1', 'i2'], inserted: 2, skipped: 0, refreshedNodeIds: [], unknownStates: [] } },
      estimateAssetImages: async () => ({ credits: 20, units: [{ label: 'reference images', count: 2 }] }),
      runAssetImages: async (_session, _workspace, input) => { calls.push({ op: 'runImages', ...input }); return { runIds: ['r1'], deferred: 0 } },
      run: async (_session, _workspace, targets) => { calls.push({ op: 'run', targets }); return { runIds: targets.map(target => `run_${target}`) } },
      findRunsByIdempotencyPrefix: async () => [],
      findRunByIdempotencyKey: async () => undefined,
      estimate: async (_session, _workspace, targets) => ({ credits: targets.length * 80 }),
      runStatus: async () => 'pending', cancelRun: async () => undefined,
      imageBindings: async () => bindings,
    },
    assets: { useImage: async (_session, _workspace, input) => { calls.push({ op: 'useImage', ...input }); return { assetRef: 'prop_1', assetName: 'Can', stateRef: 'var_prop-1-base', created: !input.asset } } },
    compose: { start: async (_session, _workspace, input) => { calls.push({ op: 'compose', ...input }); return { id: 'cmp_1' } }, status: async () => 'pending', findByRequestId: async () => undefined, cancel: async () => undefined },
    references: {
      duration: async () => videoSeconds,
      analyze: async (_session, _workspace, input) => { calls.push({ op: 'analyze_reference', ...input }); return { referenceId: 'reference_1', runId: 'run_ref' } },
      reconcile: async () => undefined,
      setUse: async (_session, _workspace, input) => { calls.push({ op: 'reference_use', ...input }); return { id: 'reference_1', name: 'ad.mp4', status: 'ready', version: 1, focus: input.focus ?? [], cast: [], allowMediaReference: input.allowMediaReference ?? false } },
      read: async () => undefined,
      fact: async () => undefined,
    },
  }
  const pack = createVideoStudioPack(ports)
  const context: ToolContext = { sessionId: 's', accountId: 'a', userId: 'u', locale: 'en', callId: 'c1', idempotencyKey: 's:c1',
    workspace: async () => workspace, existingWorkspace: () => workspace,
    attachment: async handle => handle === 'm1:0' ? { kind: 'image', name: 'can.png', ref: 'media_can' } : handle === 'm1:1' ? { kind: 'video', name: 'ad.mp4', ref: 'media_ad' } : undefined }
  const tool = (name: string): AgentTool => pack.tools.find(entry => entry.name === name)!
  return { pack, ports, calls, context, tool, setOutcome: (next: ChainOutcome) => { outcome = next }, setBindings: (next: typeof bindings) => { bindings = next },
    setVideoSeconds: (next: number | undefined) => { videoSeconds = next } }
}

describe('production facts', () => {
  test('shot continuity: on lists the seams and what continuing costs; off says so and nothing more (design 36)', () => {
    const before = baseOverview()
    const shots = [before.shots[0]!, { ...before.shots[1]!, continues: { shot: 'sh_a', basis: 'same take' }, continuedFromEarlierVersion: true as const }, before.shots[2]!]
    const on = renderProductionFacts({ ...before, continuity: true, shots }).text
    expect(on).toContain('shot continuity: on')
    expect(on).toContain('continues sh_a from its last frame; basis: same take')
    expect(on).toContain('can only start rendering once the previous unit')
    const off = renderProductionFacts({ ...before, continuity: false, shots: before.shots }).text
    expect(off).toContain('shot continuity: off')
    expect(off).not.toContain('can only start rendering once the previous unit')
  })

  test('a continuation further back, a line read as a cut, an unlinked one and a model without images are said as facts (design 39)', () => {
    const before = baseOverview()
    const basis = 'the same corridor, one take that follows her from the stairs to the door at the far end of the hall without a cut, '.repeat(3)
    const shots = [before.shots[0]!,
      { ...before.shots[1]!, continuationUnread: { written: 'sh_zz99 | same take', reason: 'missing' as const } },
      { ...before.shots[2]!, continues: { shot: 'sh_a', basis, between: 1 }, stale: true, staleReasons: ['continuation_unlinked' as const] }]
    const facts = renderProductionFacts({ ...before, continuity: true, video: { model: 'v', defaultSeconds: 5, takesImages: false }, shots })
    expect(facts.text).toContain(`basis: ${basis}`)
    expect(facts.text).toContain('1 unit stand between them: after it plays, this one takes up from that shot\'s last frame')
    expect(facts.text).toContain('its storyboard line "continues: sh_zz99 | same take" is read as a cut: no shot of the storyboard has that id')
    expect(facts.text).toContain('every image number in its prompt is one off')
    expect(facts.text).toContain('1 unit continues a unit further back')
    expect(facts.text).toContain('The current video model takes no image')
    expect(facts.describeChange(renderProductionFacts({ ...before, continuity: true, shots: before.shots }).fingerprint)).not.toBe('')
  })

  test('an image older than its state is named with what changed, and a shot says what each ref bound (design 35)', () => {
    const before = baseOverview()
    const overview: WorkspaceOverview = { ...before,
      assets: [{ ...before.assets[0]!, states: [
        { ref: 'var_char-1-base', title: 'Base', images: 1, bound: 'img_a', outdated: { reasons: ['style'], madeUnderStyle: 1 } },
        { ref: 'var_char-1-rain', title: 'Rain', images: 0 }] }],
      shots: [{ ...before.shots[0]!, bound: [{ ref: 'var_char-1-base', media: 'media_x', image: 'img_a', outdated: ['style'] }, { ref: 'var_char-1-rain', media: 'none' }] }, ...before.shots.slice(1)] }
    const facts = renderProductionFacts(overview)
    expect(facts.text).toContain('var_char-1-base "Base" 1 image, bound image made before its style (made under v1) changed (still bound)')
    expect(facts.text).toContain('[bound: var_char-1-base img_a made before its style changed; var_char-1-rain no image (words only)]')
    expect(facts.describeChange(renderProductionFacts(before).fingerprint)).toContain('images now older than their state (still bound): var_char-1-base (style changed)')
  })

  test('state the catalogue, what is missing and what went stale', () => {
    const facts = renderProductionFacts(baseOverview())
    expect(facts.text).toContain('script: v2, 900 characters')
    expect(facts.text).toContain('target length: not set')
    // The target and the model's range are facts the agent plans against; a shot outside the range is named.
    const planned = renderProductionFacts({ ...baseOverview(), targetSeconds: 30, video: { model: 'seedance-2-0', minSeconds: 4, maxSeconds: 15, defaultSeconds: 5 } })
    expect(planned.text).toContain('target length: 30s')
    expect(planned.text).toContain('video model: seedance-2-0; one shot runs 4–15s; a shot without a length runs 5s')
    expect(planned.text).toContain("12s in total; the script changed after this storyboard was written; outside the model's range: #1 (3s)")
    expect(planned.fingerprint).not.toBe(facts.fingerprint)
    expect(renderProductionFacts({ ...baseOverview(), video: { model: 'custom-video', defaultSeconds: 5 } }).text).toContain('video model: custom-video; a shot without a length runs 5s')
    expect(facts.text).toContain('var_char-1-rain "Rain" no image')
    expect(facts.text).toContain('storyboard: v1, 3 shots, 12s in total; the script changed after this storyboard was written')
    expect(facts.text).toContain('#2 sh_b "Close-up" 4s — failed: blocked by the provider')
    expect(facts.text).toContain('#3 sh_c "End" 5s — not compiled')
    expect(facts.artifacts).toEqual([
      { kind: 'reference', exists: false, attention: false },
      { kind: 'script', exists: true }, { kind: 'style', exists: true },
      { kind: 'assets', exists: true, count: '1' },
      { kind: 'storyboard', exists: true, count: '3' },
      { kind: 'shots', exists: true, count: '1/3', attention: true },
      { kind: 'edit', exists: false, attention: false },
      { kind: 'final', exists: false, attention: false },
    ])
  })

  test('describe only what changed since the model last looked', () => {
    const before = renderProductionFacts(baseOverview())
    const edited = baseOverview()
    edited.storyboard = { ...edited.storyboard!, version: 2 }
    edited.shots[1] = { ...edited.shots[1]!, status: 'succeeded' }
    const after = renderProductionFacts(edited)
    expect(after.fingerprint).not.toBe(before.fingerprint)
    expect(after.describeChange(before.fingerprint)).toBe('- storyboard v1 → v2\n- shots changed: sh_b failed→succeeded')
    expect(after.describeChange(after.fingerprint)).toBeUndefined()
    expect(renderProductionFacts(undefined).artifacts.every(artifact => !artifact.exists)).toBe(true)
  })
})

describe('video-studio pack', () => {
  test('generates its dependency note from the tools, and declares what costs money', () => {
    const { pack } = createHarness()
    const note = pack.domainNote('en')
    expect(note).toContain('- write_storyboard: needs script, style; reads assets, reference; produces storyboard')
    expect(note).toContain('- compile_shots: needs storyboard; reads assets, style, reference; produces shots')
    expect(note).toContain('- analyze_ref_video: needs nothing; produces reference')
    // A storyboard shot is a generation unit; its count and lengths are the writer's to set.
    expect(note).toContain('A shot is one generation unit')
    expect(note).toContain('A target duration alone implies neither a required sum nor a shot count.')
    // The key decisions everything after is built on: the person settles them in "confirm at key points".
    expect(pack.tools.filter(tool => tool.keyCheckpoint).map(tool => tool.name)).toEqual(['analyze_ref_video', 'write_script', 'set_style', 'extract_assets', 'revise_assets', 'write_storyboard', 'compile_shots', 'generate_asset_images', 'generate_shot_videos'])
    expect(note).toContain('- generate_shot_videos: needs shots; produces shots; reviewed inputs when present: storyboard, compilation; key review: shots; requires separate confirmation for this batch')
    expect(note).toContain('- render_final_cut: needs shots; reads edit; produces final')
    expect(note).toContain('- set_style: needs script; reads reference; produces style; reviewed inputs when present: script; key review: style')
    expect(note).toContain('- extract_assets: needs script, style; reads reference; produces assets; reviewed inputs when present: script, style; key review: assets')
    expect(note).toContain('A work review accepts only that version. The person confirms each image or video batch separately.')
    expect(note).toContain('Reference facts and the person\'s requirements have different provenance.')
    expect(pack.tools.filter(tool => tool.sideEffect === 'spend').map(tool => tool.name)).toEqual(['generate_asset_images', 'generate_shot_videos'])
    expect(pack.artifacts.map(artifact => artifact.panel)).toEqual(['production.reference', 'production.script', 'production.style', 'production.assets', 'production.storyboard', 'production.shots', 'production.edit', 'production.final'])
    expect(Object.keys(pack.probes)).toEqual([JOB_KINDS.chain, JOB_KINDS.run, JOB_KINDS.composition, JOB_KINDS.imageSync])
    expect(pack.tools.filter(tool => tool.kind === 'job').every(tool => Boolean(tool.reconcile))).toBe(true)
  })

  test('a writing tool starts its chain with an explicit intent and the person\'s words unchanged', async () => {
    const h = createHarness()
    const started = await h.tool('write_storyboard').execute(h.context, { request: '每镜 4 秒，共 8 镜', instruction: 'Vertical 9:16.', shots: ['sh_b'] })
    expect(started).toMatchObject({ status: 'started', job: { targets: [{ kind: JOB_KINDS.chain, refId: 'run_1' }] } })
    expect(h.calls[0]).toMatchObject({ chain: 'storyboard', intent: { kind: 'revise', targetIds: ['sh_b'] }, request: '每镜 4 秒，共 8 镜', instruction: 'Vertical 9:16.', idempotencyKey: 's:c1' })
    await h.tool('extract_assets').execute(h.context, { request: '' })
    expect(h.calls[1]).toMatchObject({ chain: 'assets_extract', intent: { kind: 'extract_episode' } })
  })

  test('a writing call keeps the person\'s words as theirs and passes the rest as the agent\'s addition', async () => {
    const h = createHarness()
    const context: ToolContext = { ...h.context, personWords: async () => '视频是要复刻的视频，风格一样，但是场景可以参考图片进行调整\n\n压缩时长' }
    await h.tool('write_storyboard').execute(context, {
      request: '“场景可以参考图片进行调整”\n\n场景统一使用办公环境，动作限制为坐姿口播。', instruction: '目标约 85 秒。' })
    expect(h.calls[0]).toMatchObject({ chain: 'storyboard', request: '“场景可以参考图片进行调整”', instruction: '场景统一使用办公环境，动作限制为坐姿口播。\n\n目标约 85 秒。' })
    await h.tool('write_script').execute(context, { mode: 'revise', request: '压缩时长' })
    expect(h.calls[1]).toMatchObject({ chain: 'screenplay', request: '压缩时长' })
    expect(h.calls[1]).not.toHaveProperty('instruction')
    await h.tool('extract_assets').execute(context, { request: '只做一个办公室场景' })
    expect(h.calls[2]).toMatchObject({ chain: 'assets_extract', request: '', instruction: '只做一个办公室场景' })
    // Without a record of the person's words the call passes through as written.
    await h.tool('extract_assets').execute(h.context, { request: '只做一个办公室场景' })
    expect(h.calls[3]).toMatchObject({ request: '只做一个办公室场景' })
  })

  test('B17: revision completion is a read-only observation and compiling identifies missing references', async () => {
    const h = createHarness()
    h.setOutcome({ status: 'succeeded', text: '', assetChanges: { summary: '4 asset changes applied.', refs: ['char_voice-cursor', 'var_char-voice-cursor-window-outfit', 'char_1'] } })
    const outcome = { targets: [{ kind: JOB_KINDS.chain, refId: 'run_1', status: 'succeeded' as const }] }
    await h.tool('revise_assets').complete!(h.context, { request: 'outfits' }, outcome)
    expect(h.calls).toHaveLength(0)
    h.setOutcome({ status: 'succeeded', text: '', plan: { planId: 'p', items: 2, blocked: 0, failed: 0, warnings: 3, warningDetails: [
      { shot: 'sh_a', code: 'source_reference_stale', message: '源分镜引用 @var_char-voice-cursor-window-outfit 已不在资产清单中。' },
      { shot: 'sh_a', code: 'source_reference_stale', message: '源分镜引用 @var_char-1-base 已不在资产清单中。' },
      { shot: 'sh_b', code: 'source_reference_omitted', message: 'omitted' }] } })
    const compiled = await h.tool('compile_shots').complete!(h.context, { scope: 'all', request: '' }, outcome)
    expect(compiled.summary).toContain('1 shot compiled without refs their storyboard names, so without those images: sh_a (@var_char-voice-cursor-window-outfit, @var_char-1-base).')
  })

  test('write_storyboard may start from an earlier version, and says which shots lost most of their text', async () => {
    const h = createHarness()
    const whole = 'Composition 1. The presenter sits at the window desk, laptop open, speaking to camera about speed. '.repeat(8)
    h.ports.reader.document = async (_session, _workspace, _kind, range) => {
      const version = range.version ?? 3
      const text = version === 2 ? `#shot 1 [sh_a]\n---\n${whole}\n\n#shot 2 [sh_b]\n---\n${whole}` : `#shot 1 [sh_a]\n---\nOnly the refs are corrected; everything else stays.\n\n#shot 2 [sh_b]\n---\n${whole} New line.`
      return { id: 'doc_b', version, currentVersion: 3, text, totalCharacters: text.length }
    }
    expect(await h.tool('write_storyboard').execute(h.context, { request: 'restore', from: 9 })).toMatchObject({ status: 'error', summary: 'The storyboard is at v3; there is no v9.' })
    await h.tool('write_storyboard').execute(h.context, { request: 'restore the shots', from: 2, shots: ['sh_a'] })
    expect(h.calls.at(-1)).toMatchObject({ chain: 'storyboard', intent: { kind: 'revise', targetIds: ['sh_a'], baseVersion: 2 } })
    await h.tool('write_storyboard').execute(h.context, { request: 'rewrite from v2', from: 2 })
    expect(h.calls.at(-1)).toMatchObject({ chain: 'storyboard', intent: { kind: 'generate', baseVersion: 2 } })
    h.setOutcome({ status: 'succeeded', text: '', document: { id: 'doc_b', kind: 'storyboard', version: 3, characters: 900 } })
    const outcome = { targets: [{ kind: JOB_KINDS.chain, refId: 'run_1', status: 'succeeded' as const }] }
    const done = await h.tool('write_storyboard').complete!(h.context, { request: '' }, outcome)
    expect(done.summary).toMatch(/These shots are much shorter than in v2: sh_a \d+ → \d+ characters\.$/)
    expect(done.summary).not.toContain('sh_b')
  })

  test('review_shots looks at the rendered shots only, as a background run of the review chain, and reports what it saw', async () => {
    const h = createHarness()
    const started = await h.tool('review_shots').execute({ ...h.context, autonomy: 'auto' }, { shots: 'all', request: '' })
    expect(started).toMatchObject({ status: 'started', summary: 'Looking at 1 rendered shot (#1).', job: { targets: [{ kind: JOB_KINDS.chain, refId: 'run_1' }] } })
    expect(h.calls[0]).toMatchObject({ chain: 'review', intent: { kind: 'review', shots: [{ id: 'sh_a', label: '#1 sh_a', mediaObjectId: 'media_a' }] } })
    expect(await h.tool('review_shots').execute(h.context, { shots: ['sh_b', 'sh_c'], request: '' })).toMatchObject({ status: 'error', summary: 'None of those shots has a rendered video yet.' })
    h.setOutcome({ status: 'succeeded', text: '#1 sh_a: one office, the reference\'s street is missing; her hair stands out stiffly.' })
    const outcome = { targets: [{ kind: JOB_KINDS.chain, refId: 'run_1', status: 'succeeded' as const }] }
    expect(await h.tool('review_shots').complete!(h.context, { shots: 'all', request: '' }, outcome))
      .toMatchObject({ status: 'succeeded', summary: '#1 sh_a: one office, the reference\'s street is missing; her hair stands out stiffly.' })
    expect(h.pack.domainNote('en')).toContain('review_shots is a review round against the request and available evidence')
  })

  test('review_shots shows each shot beside its other takes and what watching them found (design 40 §2.1)', async () => {
    const h = createHarness()
    h.ports.editing = {
      round: async () => ({ allowed: true, used: 1, limit: 3 }),
      takes: async () => ({ items: [
        { shotId: 'sh_a', mediaObjectId: 'media_a', index: 2 },
        { shotId: 'sh_a', mediaObjectId: 'media_old', index: 1, stale: true, observed: { summary: 'She turns at the door.', usable: [], defects: [] } },
        { shotId: 'sh_a', mediaObjectId: 'media_gone', index: 3, missing: true },
      ] }),
    } as unknown as NonNullable<ProductionPorts['editing']>
    await h.tool('review_shots').execute({ ...h.context, autonomy: 'auto', settings: { ...h.context.settings, editing: 'advanced' } }, { shots: 'all', request: '' })
    expect(h.calls[0]).toMatchObject({ chain: 'review', intent: { kind: 'review', shots: [{ id: 'sh_a', mediaObjectId: 'media_a',
      otherTakes: [{ mediaObjectId: 'media_old', label: '#1 take 1 (from an earlier prompt)', observed: { summary: 'She turns at the door.' } }] }], editing: 'advanced' } })
    expect((h.calls[0] as { intent: { shots: Array<{ otherTakes: unknown[] }> } }).intent.shots[0]!.otherTakes).toHaveLength(1)
    // In simple mode the cut joins current takes whole: other takes are not footage.
    await h.tool('review_shots').execute({ ...h.context, autonomy: 'auto', idempotencyKey: 'simple' }, { shots: 'all', request: '' })
    expect(h.calls.at(-1)).toMatchObject({ chain: 'review', intent: { kind: 'review', editing: 'simple' } })
    expect((h.calls.at(-1) as { intent: { shots: Array<{ otherTakes?: unknown[] }> } }).intent.shots[0]!.otherTakes).toBeUndefined()
  })

  test('read_document opens an earlier version, marked as earlier, and a read from the start lists the versions', async () => {
    const h = createHarness()
    expect(await h.tool('read_document').execute(h.context, { kind: 'script', version: 1 })).toMatchObject({ status: 'ok',
      summary: 'script v1 (an earlier version; the current one is v2), characters 0–5 of 5.',
      data: { version: 1, currentVersion: 2, text: 'first', versions: [{ version: 2, by: 'person' }, { version: 1, by: 'agent' }] } })
    const later = await h.tool('read_document').execute(h.context, { kind: 'script', offset: 2 })
    expect(later).toMatchObject({ status: 'ok', summary: 'script v2, characters 2–5 of 3.' })
    expect((later as { data: Record<string, unknown> }).data).not.toHaveProperty('versions')
  })

  test('a script revision may start from an earlier version that exists', async () => {
    const h = createHarness()
    await h.tool('write_script').execute(h.context, { mode: 'revise', request: '基于第 1 版改', from: 1 })
    expect(h.calls[0]).toMatchObject({ chain: 'screenplay', intent: { kind: 'revise', baseVersion: 1 }, request: '基于第 1 版改' })
    expect(await h.tool('write_script').execute(h.context, { mode: 'revise', request: '基于第 5 版改', from: 5 }))
      .toMatchObject({ status: 'error', summary: 'The script is at v2; there is no v5.' })
    await h.tool('write_script').execute(h.context, { mode: 'generate', request: '重写', from: 1 })
    expect(h.calls.at(-1)).toMatchObject({ chain: 'screenplay', intent: { kind: 'generate' } })
  })

  test('failed planning is partial in extraction and revision, a retry is limited to that plan and renders nothing', async () => {
    const issues = [2, 3, 4, 11].map(i => ({ title: 'State ' + i, state: 'v' + i, view: 'portrait', status: 'failed' as const, code: 'image_plan_generation_failed' }))
    const imagePlan = { planId: 'source', total: 28, ready: 24, failed: 4, blocked: 0, issues, canRetry: true }
    const h = createHarness({ ...baseOverview(), imagePlan })
    h.setOutcome({ status: 'succeeded', text: '', assetChanges: { summary: '60 changes.' }, imagePlan,
      plan: { planId: 'source', items: 28, failed: 4, blocked: 0 } })
    const outcome = { targets: [{ kind: JOB_KINDS.chain, refId: 'run_1', status: 'succeeded' as const }] }
    for (const name of ['extract_assets', 'revise_assets', 'retry_asset_plan']) {
      const result = await h.tool(name).complete!(h.context, {}, outcome)
      expect(result).toMatchObject({ status: 'partial', data: { plannedImages: 24, imagePlanId: 'source', imagePlan } })
      expect(result.summary).toContain('24/28 planned, 4 failed')
      expect(result.summary).toContain('State 11')
    }
    const state = renderProductionFacts({ ...baseOverview(), imagePlan })
    expect(state.text).toContain('24/28 planned, 4 failed')
    expect(state.text).toContain('State 2')
    expect((await h.tool('retry_asset_plan').execute(h.context, { planId: 'previous' })).status).toBe('error')
    expect(h.calls).toHaveLength(0)
    expect((await h.tool('retry_asset_plan').execute(h.context, { planId: 'source' })).status).toBe('started')
    expect(h.calls).toMatchObject([{ op: 'invoke', intent: { kind: 'fill_gaps', retryPlanId: 'source', targetIds: ['v2#portrait', 'v3#portrait', 'v4#portrait', 'v11#portrait'] } }])
    h.ports.reader.supplementaryPlan = async () => ({ ...imagePlan, planId: 'supplement' })
    expect((await h.tool('retry_asset_plan').execute(h.context, { planId: 'supplement' })).status).toBe('started')
    h.setOutcome({ status: 'succeeded', text: '', plan: { planId: 'old', items: 28, failed: 3, blocked: 1 } })
    expect(await h.tool('extract_assets').complete!(h.context, {}, outcome)).toMatchObject({ status: 'partial', data: { plannedImages: 24 } })
  })

  test('a chain that asks instead of working is a failed job that says what it needs', async () => {
    const h = createHarness()
    const outcome = { targets: [{ kind: JOB_KINDS.chain, refId: 'run_1', status: 'succeeded' as const }] }
    h.setOutcome({ status: 'succeeded', text: '', needs: 'Which shots should change?' })
    expect(await h.tool('write_storyboard').complete!(h.context, { request: '' }, outcome)).toEqual({ status: 'failed', summary: 'Writing the storyboard did not run. It needs: Which shots should change?' })
    h.setOutcome({ status: 'succeeded', text: 'ok', document: { id: 'doc_b', kind: 'storyboard', version: 3, characters: 1200 } })
    expect(await h.tool('write_storyboard').complete!(h.context, { request: '' }, outcome)).toMatchObject({ status: 'succeeded', artifacts: [{ pack: 'production', kind: 'storyboard', version: 3 }] })
    h.setOutcome({ status: 'succeeded', text: 'ok', assetChanges: { summary: '3 asset changes applied.' }, plan: { planId: 'plan_9', items: 4, blocked: 0, failed: 0 } })
    const extracted = await h.tool('extract_assets').complete!(h.context, { request: '' }, outcome)
    expect(extracted).toMatchObject({ status: 'succeeded', data: { imagePlanId: 'plan_9', plannedImages: 4 } })
    // A completion without fresh execution authority only reports the candidate.
    expect(h.calls.some(call => call.op === 'place' || call.op === 'runImages')).toBe(false)
    h.setOutcome({ status: 'succeeded', text: 'ok', assetChanges: { summary: '2 asset changes applied.' }, plan: { planId: 'plan_11', items: 2, blocked: 0, failed: 0 } })
    await h.tool('revise_assets').complete!(h.context, { request: 'redo' }, outcome)
    expect(h.calls.some(call => call.op === 'place')).toBe(false)
    h.setOutcome({ status: 'succeeded', text: 'ok', plan: { planId: 'plan_10', items: 6, blocked: 0, failed: 0, warnings: 2 } })
    const compiled = await h.tool('compile_shots').complete!(h.context, { scope: 'all', request: '' }, outcome)
    expect(compiled).toMatchObject({ status: 'succeeded', data: { warningCount: 2 } })
    expect(compiled.summary).toContain('2 non-blocking compiler warnings were recorded.')
  })

  test('rendering shots picks only what needs it and refuses shots that are not compiled', async () => {
    const h = createHarness()
    const tool = h.tool('generate_shot_videos')
    expect(await tool.estimate!(h.context, { shots: 'missing' })).toEqual({ credits: 80 })
    expect(await tool.execute(h.context, { shots: 'missing' })).toMatchObject({ status: 'started', job: { targets: [{ kind: JOB_KINDS.run, refId: 'run_n_b' }] } })
    expect(h.calls.at(-1)).toEqual({ op: 'run', targets: ['n_b'] })
    expect(await tool.execute(h.context, { shots: ['sh_c'] })).toMatchObject({ status: 'error' })
    expect(await tool.complete!(h.context, { shots: 'missing' }, { targets: [{ kind: JOB_KINDS.run, refId: 'run_n_b', status: 'failed' }] }))
      .toMatchObject({ status: 'failed', data: { failed: [{ id: 'sh_b', index: 2, reason: 'blocked by the provider' }] } })
  })

  test('compiling keeps a prompt the person edited by hand unless told to replace it; "stale" takes only out-of-date shots', async () => {
    const overview = baseOverview()
    overview.shots = [
      { id: 'sh_a', index: 1, title: 'A', target: 'n_a', status: 'succeeded', stale: true, promptEdited: true },
      { id: 'sh_b', index: 2, title: 'B', target: 'n_b', status: 'ready', stale: true },
      { id: 'sh_c', index: 3, title: 'C', status: 'not_compiled' },
      { id: 'sh_d', index: 4, title: 'D', target: 'n_d', status: 'ready' },
    ]
    const h = createHarness(overview)
    const tool = h.tool('compile_shots')
    expect(tool.direct).toBe(true)
    const targets = () => (h.calls.at(-1) as { intent: { kind: string; targetIds?: string[] } }).intent
    const stale = await tool.execute(h.context, { scope: 'stale', request: '' })
    expect(targets()).toEqual({ kind: 'fill_gaps', targetIds: ['sh_b'] })
    expect('summary' in stale ? stale.summary : '').toContain('Kept the prompt the person edited by hand: #1 sh_a')
    const protectedResult = await tool.execute(h.context, { scope: 'revise', shots: ['sh_a'], request: '修改' })
    expect(protectedResult).toMatchObject({ status: 'ok', summary: expect.stringContaining('none compiled') })
    const request = await tool.execute(h.context, { scope: 'revise', shots: ['sh_a'], request: '修改', replaceEdited: true })
    expect(request.status).toBe('ask')
    expect(targets()).toEqual({ kind: 'fill_gaps', targetIds: ['sh_b'] })
    await tool.execute(h.context, { scope: 'revise', shots: ['sh_b'], request: '修改' })
    expect(targets()).toEqual({ kind: 'fill_gaps', targetIds: ['sh_b'] })
    const accepted = { ...h.context, answeredQuestion: async () => ({ gateId: 'decision', optionId: 'replace' }) }
    await tool.execute(accepted, { scope: 'stale', request: '', replaceEdited: true })
    expect(targets()).toEqual({ kind: 'fill_gaps', targetIds: ['sh_a', 'sh_b'] })
    await tool.execute(h.context, { scope: 'all', request: '' })
    expect(targets()).toEqual({ kind: 'fill_gaps', targetIds: ['sh_b', 'sh_c', 'sh_d'] })
    await tool.execute(accepted, { scope: 'all', request: '', replaceEdited: true })
    expect(targets()).toEqual({ kind: 'compile_episode' })
    await tool.execute(h.context, { scope: 'missing', request: '' })
    expect(targets()).toEqual({ kind: 'fill_gaps', targetIds: ['sh_c'] })
    expect(await tool.execute(h.context, { scope: 'stale', request: '', shots: ['sh_d'] })).toMatchObject({ status: 'ok', summary: 'No compiled shot is out of date.' })
    expect(renderProductionFacts(overview).text).toContain('shots whose video prompt the person edited by hand: #1 sh_a')
  })

  test('shots the platform refused to start are named with the reason, and only the started ones are followed', async () => {
    const overview = baseOverview()
    overview.shots = [...overview.shots, { id: 'sh_e', index: 5, title: 'Fresh', target: 'n_e', status: 'ready' }]
    const h = createHarness(overview)
    h.ports.canvas.run = async (_session, _workspace, targets) => ({ runIds: targets.filter(target => target !== 'n_e').map(target => `run_${target}`),
      refused: [{ target: 'n_e', reason: 'No AI connection can run this generation (AI_CREDENTIAL_INVALID).' }] })
    const result = await h.tool('generate_shot_videos').execute(h.context, { shots: 'missing' })
    expect(result).toMatchObject({ status: 'started', job: { targets: [{ kind: JOB_KINDS.run, refId: 'run_n_b' }] } })
    expect('summary' in result ? result.summary : '').toContain('1 shots are rendering: #2.')
    expect('summary' in result ? result.summary : '').toContain('Not started, the platform refused them: #5 sh_e (No AI connection can run this generation (AI_CREDENTIAL_INVALID).)')
  })

  test('broad render scopes skip stale shots consistently in estimate and execute', async () => {
    const overview = baseOverview()
    overview.shots = [
      ...overview.shots,
      { id: 'sh_d', index: 4, title: 'Old', target: 'n_d', status: 'succeeded', stale: true, videoMediaObjectId: 'media_old' },
      { id: 'sh_e', index: 5, title: 'Fresh', target: 'n_e', status: 'ready' },
    ]
    const h = createHarness(overview)
    const tool = h.tool('generate_shot_videos')
    // all selects the three usable compiled nodes (a, b, e); stale d is not
    // included in the estimate or submitted to the canvas.
    expect(await tool.estimate!(h.context, { shots: 'all' })).toEqual({ credits: 240 })
    expect(await tool.execute(h.context, { shots: 'all' })).toMatchObject({ status: 'started' })
    expect(h.calls.at(-1)).toEqual({ op: 'run', targets: ['n_a', 'n_b', 'n_e'] })
    expect((await tool.execute(h.context, { shots: 'missing' })).status).toBe('started')
    expect(h.calls.at(-1)).toEqual({ op: 'run', targets: ['n_b', 'n_e'] })
  })

  test('a named out-of-date shot requires recompilation, including its continuation', async () => {
    const overview = baseOverview()
    overview.shots = [...overview.shots,
      { id: 'sh_d', index: 4, title: 'Old', target: 'n_d', status: 'succeeded', stale: true, staleReasons: ['shot_changed'], videoMediaObjectId: 'media_old' }]
    const h = createHarness(overview)
    const tool = h.tool('generate_shot_videos')
    expect((await tool.estimate!(h.context, { shots: ['sh_d'] }))?.credits).toBe(0)
    const result = await tool.execute(h.context, { shots: ['sh_d'] })
    expect(result).toMatchObject({ status: 'ok' })
    expect(JSON.stringify(result)).toContain('recompile: #4 sh_d')
    overview.shots.push({ id: 'sh_e', index: 5, title: 'Continue', target: 'n_e', status: 'ready', continues: { shot: 'sh_d' } })
    expect(await tool.execute(h.context, { shots: ['sh_e'] })).toMatchObject({ status: 'error' })
    expect(h.calls.some(call => call.op === 'run')).toBe(false)
    expect(renderProductionFacts(overview).text).toContain('out of date: its storyboard text changed since it was compiled')
  })

  test('continuations start with the shots they continue, in storyboard order; the platform holds them until those finish (design 38)', async () => {
    const overview = baseOverview()
    overview.shots = [
      { id: 'sh_a', index: 1, title: 'Walk', target: 'n_a', status: 'succeeded', videoMediaObjectId: 'media_a1' },
      { id: 'sh_b', index: 2, title: 'Door', target: 'n_b', status: 'succeeded', videoMediaObjectId: 'media_b1', continues: { shot: 'sh_a' } },
      { id: 'sh_c', index: 3, title: 'Hall', target: 'n_c', status: 'ready', continues: { shot: 'sh_b' } },
    ]
    const h = createHarness(overview)
    const started = await h.tool('generate_shot_videos').execute(h.context, { shots: 'all' })
    expect(h.calls.at(-1)).toEqual({ op: 'run', targets: ['n_a', 'n_b', 'n_c'] })
    expect(JSON.stringify(started)).toContain('#2 sh_b (after #1), #3 sh_c (after #2)')
  })

  test('a named continuation whose earlier shot has no video brings it along; one that cannot be rendered is named', async () => {
    const overview = baseOverview()
    overview.shots = [
      { id: 'sh_a', index: 1, title: 'Walk', target: 'n_a', status: 'ready' },
      { id: 'sh_b', index: 2, title: 'Door', target: 'n_b', status: 'ready', continues: { shot: 'sh_a' } },
      { id: 'sh_x', index: 3, title: 'Unplanned', status: 'not_compiled' },
      { id: 'sh_y', index: 4, title: 'After it', target: 'n_y', status: 'ready', continues: { shot: 'sh_x' } },
      { id: 'sh_f', index: 5, title: 'Failed again', target: 'n_f', status: 'failed', earlierVideo: true },
      { id: 'sh_g', index: 6, title: 'After failed', target: 'n_g', status: 'ready', continues: { shot: 'sh_f' } },
    ]
    const h = createHarness(overview)
    const started = await h.tool('generate_shot_videos').execute(h.context, { shots: ['sh_b', 'sh_y', 'sh_g'] })
    expect(h.calls.at(-1)).toEqual({ op: 'run', targets: ['n_a', 'n_b', 'n_g'] })
    expect(JSON.stringify(started)).toContain('Rendered along with the shots that continue them, having no video: #1 sh_a')
    expect(JSON.stringify(started)).toContain('#4 sh_y (continues #3 sh_x, not compiled)')
  })

  test('the result says which continuations opened on the earlier version because the new render failed', async () => {
    const overview = baseOverview()
    overview.shots = [
      { id: 'sh_a', index: 1, title: 'Walk', target: 'g_a', status: 'failed', earlierVideo: true },
      { id: 'sh_b', index: 2, title: 'Door', target: 'g_b', status: 'succeeded', videoMediaObjectId: 'media_b2', continues: { shot: 'sh_a' } },
    ]
    const h = createHarness(overview)
    h.ports.canvas.findRunByIdempotencyKey = async (_session, _workspace, key) => key.endsWith(':node:g_a') ? 'run_a' : key.endsWith(':node:g_b') ? 'run_b' : undefined
    const done = await h.tool('generate_shot_videos').complete!(h.context, { shots: 'all' }, { targets: [
      { kind: JOB_KINDS.run, refId: 'run_a', status: 'failed' as const }, { kind: JOB_KINDS.run, refId: 'run_b', status: 'succeeded' as const }] })
    expect(done).toMatchObject({ status: 'partial' })
    expect(done.summary).toContain('Opened on the earlier version of the shot they continue, whose new render failed: #2 sh_b (continues #1)')
    expect('continueWith' in done && done.continueWith).toBeFalsy()
  })

  test('a legacy job never buys unstarted shots from a completion callback', async () => {
    const overview = baseOverview()
    overview.shots = [
      { id: 'sh_a', index: 1, title: 'Walk', target: 'g_a', status: 'succeeded', videoMediaObjectId: 'media_a2' },
      { id: 'sh_b', index: 2, title: 'Door', target: 'g_b', status: 'succeeded', videoMediaObjectId: 'media_b1', continues: { shot: 'sh_a' } },
    ]
    const h = createHarness(overview)
    const keys = [`${h.context.idempotencyKey}:node:g_a`]
    h.ports.canvas.run = async (_session, _workspace, targets, idempotencyKey) => {
      h.calls.push({ op: 'run', targets: [...targets] })
      targets.forEach(target => keys.push(`${idempotencyKey}:node:${target}`))
      return { runIds: targets.map(target => `run_${target}`) }
    }
    h.ports.canvas.findRunByIdempotencyKey = async (_session, _workspace, key) => keys.includes(key) ? 'run' : undefined
    const next = await h.tool('generate_shot_videos').complete!(h.context, { shots: 'all' }, { targets: [{ kind: JOB_KINDS.run, refId: 'run_g_a', status: 'succeeded' as const }] })
    expect(h.calls.some(call => call.op === 'run')).toBe(false)
    expect(next.continueWith).toBeUndefined()
  })

  test('naming an uncompiled shot alongside compiled ones renders those and names the rest', async () => {
    const h = createHarness()
    const result = await h.tool('generate_shot_videos').execute(h.context, { shots: ['sh_b', 'sh_c'] })
    expect(result).toMatchObject({ status: 'started' })
    expect(JSON.stringify(result)).toContain('Not compiled or unknown, left out: sh_c')
  })

  test('a final cut is verified only against what is certainly false', async () => {
    const shots = [{ id: 'sh_a', index: 1, title: 'A', target: 'n_a', status: 'succeeded' as const, videoMediaObjectId: 'media_a2' }]
    const ready: WorkspaceOverview = { ...baseOverview(), shots, finalCut: { id: 'cut', status: 'succeeded', clips: 1, createdAt: '2026-11-19T00:00:00.000Z', mediaObjectId: 'output', clipMedia: ['media_a2'] } }
    const verify = (overview: WorkspaceOverview) => createHarness(overview).pack.verifyCompletion!({ projectId: 'p', episodeId: 'e', workflowId: 'w' }, {} as never, { goal: 'ad', artifactRef: 'production:final' })
    expect(await verify(ready)).toMatchObject({ valid: true, actual: { id: 'cut' } })
    expect(await verify({ ...ready, finalCut: { ...ready.finalCut!, clipMedia: ['media_a1'] } })).toMatchObject({ valid: false, reason: expect.stringContaining('since been replaced') })
    expect(await verify({ ...ready, finalCut: { ...ready.finalCut!, status: 'failed' } })).toMatchObject({ valid: false })
    expect(await createHarness(ready).pack.verifyCompletion!(undefined, {} as never, { goal: 'ad', artifactRef: 'production:script' })).toMatchObject({ valid: false })
  })

  test('an attached image becomes an asset\'s reference; a file that is not an image, or an unknown handle, is refused', async () => {
    const h = createHarness()
    const tool = h.tool('use_attached_image')
    expect(tool).toMatchObject({ kind: 'instant', sideEffect: 'draft', requires: [] })
    const useQuote = 'Use this photo as the main image for Sparkling water.'
    const context = { ...h.context, latestInput: async () => ({ id: 'm1', text: useQuote, images: ['m1:0'] }) }
    expect(await tool.execute(context, { attachment: 'm1:0', useQuote, name: 'Sparkling water', type: 'prop' })).toMatchObject({ status: 'ok', artifacts: [{ pack: 'production', kind: 'assets' }] })
    expect(h.calls.at(-1)).toEqual({ op: 'useImage', imageRef: 'media_can', name: 'Sparkling water', type: 'prop' })
    expect(await tool.execute(h.context, { attachment: 'm9:9', asset: 'prop_1' })).toMatchObject({ status: 'error' })
    expect(await tool.execute({ ...h.context, attachment: async () => ({ kind: 'file', name: 'brief.pdf', ref: 'media_pdf' }) }, { attachment: 'm1:1', asset: 'prop_1' })).toMatchObject({ status: 'error', summary: '"brief.pdf" is not an image.' })
    expect(h.calls.filter(call => call.op === 'useImage')).toHaveLength(1)
  })

  test('the settled length is recorded on the workspace, and the result says how many shots it takes', async () => {
    const h = createHarness({ ...baseOverview(), video: { model: 'seedance-2-0', minSeconds: 4, maxSeconds: 15, defaultSeconds: 5 } })
    const result = await h.tool('set_target_length').execute(h.context, { seconds: 30, basis: 'The person asked for 30 seconds.' })
    expect(h.calls).toEqual([{ op: 'target', seconds: 30 }])
    expect(result).toEqual({ status: 'ok', summary: 'Target length is 30s. With seedance-2-0 one shot (one generation, which may hold several cuts) runs 4–15s; how many shots the length takes and how long each runs is decided when the storyboard is written.' })
  })

  test('reference images report how many were attached to their assets, and why the rest were not', async () => {
    const h = createHarness()
    const images = h.tool('generate_asset_images')
    const outcome = { targets: [{ kind: JOB_KINDS.run, refId: 'r1', status: 'succeeded' as const }] }
    expect(await images.complete!(h.context, { planId: 'plan_9' }, outcome)).toMatchObject({
      status: 'partial', data: { code: 'ASSET_IMAGE_RESULTS_EMPTY', stage: 'attachment_lookup', successfulRunIds: ['r1'] },
    })
    h.setBindings([{ ref: 'var_char-1-base', asset: 'Lin', state: 'Base', status: 'done' },
      { ref: 'var_char-1-rain', asset: 'Lin', state: 'Rain', status: 'skipped', reason: 'requirements_changed' }])
    const partial = await images.complete!(h.context, { planId: 'plan_9' }, outcome)
    expect(partial).toMatchObject({ status: 'partial', data: { notAttached: [{ ref: 'var_char-1-rain', reason: 'requirements_changed' }] } })
    expect(partial.summary).toContain('Of the 2 images rendered, 1 were attached')
    expect(partial.summary).toContain('var_char-1-rain (made for an earlier version of the asset description or the style)')
  })

  test('a failed image run says why, and a missing plan cannot authorize a different image plan', async () => {
    const h = createHarness()
    h.ports.canvas.runErrors = async (_session, runIds) => runIds.map(runId => ({ runId, reason: 'The user-configured AI provider request failed (HTTP 429, quota_exceeded): key quota exceeded' }))
    const images = h.tool('generate_asset_images')
    const failed = await images.complete!(h.context, { planId: 'plan_9' }, { targets: [{ kind: JOB_KINDS.run, refId: 'r1', status: 'failed' as const }] })
    expect(failed).toMatchObject({ status: 'failed' })
    expect('summary' in failed ? failed.summary : '').toContain('1 of 1 runs did not finish successfully: The user-configured AI provider request failed (HTTP 429, quota_exceeded)')
    h.ports.canvas.placeAssetImages = async () => ({ sectionId: 'sec', nodeIds: ['i1'], inserted: 1, skipped: 0, refreshedNodeIds: [], unknownStates: [], planId: 'plan_latest' })
    const started = await images.execute(h.context, { planId: 'plan_garbled' })
    expect(started.status).toBe('error')
    expect(h.calls.some(call => call.op === 'runImages')).toBe(false)
    expect(images.parameters.safeParse({}).success).toBe(true)
  })

  test('real-person mode is the person\'s switch; a shot refused for a real face is stated with its fix', async () => {
    const overview = baseOverview()
    overview.realPerson = { on: false, available: true }
    overview.shots = [...overview.shots, { id: 'sh_d', index: 4, title: 'Face', target: 'n_d', status: 'failed', error: 'real face', rejection: 'real_person' }]
    const h = createHarness(overview)
    const tool = h.tool('set_real_person_mode')
    expect(tool).toMatchObject({ personOnly: true, direct: true, local: true })
    const done = await tool.execute(h.context, { on: true })
    expect(h.calls).toContainEqual({ op: 'realPerson', on: true })
    expect('summary' in done ? done.summary : '').toContain('can now be rendered again: #4 sh_d')
    const facts = renderProductionFacts(overview).text
    expect(facts).toContain('real-person mode: off (the person can switch it on)')
    expect(facts).toContain("shots the provider refused for a real person's face: #4 sh_d; they need real-person mode, which only the person switches on")
    expect(h.pack.domainNote('en')).toContain('a setting only the person switches')
  })

  test('the frame is a setting of the canvas; shots compiled before keep theirs', async () => {
    const h = createHarness()
    const set = await h.tool('set_frame').execute(h.context, { aspect: '9:16', basis: 'Vertical feed ad.' })
    expect(h.calls).toContainEqual({ op: 'frame', aspect: '9:16' })
    expect(set).toMatchObject({ status: 'ok', summary: 'Frame is 9:16. 2 shots were compiled before this and keep their frame until compiled again.' })
  })

  test('a model no connection can run is stated in the facts', () => {
    const facts = renderProductionFacts({ ...baseOverview(), video: { model: 'seedance', defaultSeconds: 5, aspect: '9:16', unavailable: 'AI_CREDENTIAL_MISSING' },
      image: { model: 'seedream', unavailable: 'AI_CREDENTIAL_MISSING' } }).text
    expect(facts).toContain('a shot without a length runs 5s; frame 9:16')
    expect(facts).toContain('no connection can run seedance (AI_CREDENTIAL_MISSING): shot videos cannot be rendered')
    expect(facts).toContain('image model: seedream; no connection can run it (AI_CREDENTIAL_MISSING)')
  })

  test('reference images are placed, then run; the final cut needs every shot or a named order', async () => {
    const h = createHarness()
    expect(await h.tool('generate_asset_images').execute(h.context, { planId: 'plan_9' })).toMatchObject({ status: 'started', job: { targets: [{ kind: JOB_KINDS.run, refId: 'r1' }] } })
    expect(h.calls.map(call => call.op)).toEqual(['place', 'runImages'])
    // Named states are placed for refresh; whatever the placement reports as refreshed is rendered again.
    await h.tool('generate_asset_images').execute(h.context, { planId: 'plan_9', regenerate: ['var_char-1-base'] })
    expect(h.calls.at(-2)).toMatchObject({ op: 'place', planId: 'plan_9', regenerate: ['var_char-1-base'] })
    expect(h.calls.at(-1)).toMatchObject({ op: 'runImages', again: [] })
    h.calls.length = 2
    const cut = h.tool('render_final_cut')
    expect(await cut.execute(h.context, {})).toMatchObject({ status: 'error' })
    expect(await cut.execute(h.context, { shots: ['sh_a'] })).toMatchObject({ status: 'started', job: { targets: [{ kind: JOB_KINDS.composition, refId: 'cmp_1' }] } })
    expect(h.calls.at(-1)).toMatchObject({ op: 'compose', clips: [{ mediaObjectId: 'media_a', shotId: 'sh_a', label: '#1 Station' }], requestId: 's:c1' })
    // The wait covers every attempt the composer may make.
    expect(await cut.execute(h.context, { shots: ['sh_a'] })).toMatchObject({ job: { timeoutMs: FINAL_CUT_WAIT_MS } })
  })

  test('a failed final cut says why, from the recorded reason; one still being made says so', () => {
    expect(finalCutFailure({ status: 'failed', errorCode: 'MEDIA_COMPOSITION_DOWNLOAD_FAILED' }))
      .toBe('The final cut could not be produced (the shot videos could not be read from storage, MEDIA_COMPOSITION_DOWNLOAD_FAILED). The shot videos are unchanged; it can be tried again.')
    expect(finalCutFailure({ status: 'failed', errorCode: 'MEDIA_COMPOSITION_CLIP_INVALID' })).toContain('(it failed, MEDIA_COMPOSITION_CLIP_INVALID)')
    expect(finalCutFailure({ status: 'failed' })).toBe('The final cut could not be produced. The shot videos are unchanged; it can be tried again.')
    expect(finalCutFailure({ status: 'running' })).toContain('still being made')
  })
})

describe('reference video', () => {
  test('a video attachment is analysed; anything else, or a long video not yet confirmed, is not started', async () => {
    const h = createHarness()
    const analyze = h.tool('analyze_ref_video')
    expect(await analyze.execute(h.context, { attachment: 'm1:0', request: '' })).toMatchObject({ status: 'error', summary: '"can.png" is not a video.' })
    expect(await analyze.execute(h.context, { request: '' })).toMatchObject({ status: 'error' })
    h.setVideoSeconds(400)
    expect(await analyze.execute(h.context, { attachment: 'm1:1', request: '' })).toMatchObject({ status: 'ask' })
    expect(h.calls.some(call => call.op === 'analyze_reference')).toBe(false)
    expect(await analyze.execute(h.context, { attachment: 'm1:1', confirmed: true, focus: ['camera'], request: '复刻运镜' }))
      .toMatchObject({ status: 'started', job: { targets: [{ kind: JOB_KINDS.chain, refId: 'run_ref' }] } })
    expect(h.calls.at(-1)).toMatchObject({ op: 'analyze_reference', mediaObjectId: 'media_ad', name: 'ad.mp4', scope: 'all', focus: ['camera'], request: '复刻运镜', idempotencyKey: 's:c1' })
    await analyze.execute(h.context, { retry: 'failed', request: '' })
    expect(h.calls.at(-1)).toMatchObject({ op: 'analyze_reference', scope: 'failed' })
  })

  test('an analysis the service lost says why, from its run, instead of "no reason" (design 35)', async () => {
    const h = createHarness({ ...baseOverview(), reference: { id: 'reference_1', name: 'ad.mp4', status: 'failed' as const, version: 0, focus: [], cast: [], allowMediaReference: false } })
    h.setOutcome({ status: 'failed', text: '', error: 'CHAT_RUN_INTERRUPTED: the service running it stopped (a restart) before a complete answer was saved' })
    const result = await h.tool('analyze_ref_video').complete!(h.context, {}, { status: 'failed', targets: [{ refId: 'run_ref', status: 'failed' }] } as never)
    expect(result).toMatchObject({ status: 'failed', summary: expect.stringContaining('CHAT_RUN_INTERRUPTED: the service running it stopped') })
  })

  test('what to follow is recorded through the reference tools; clips are the person\'s switch', async () => {
    const h = createHarness()
    expect(await h.tool('set_ref_use').execute(h.context, { focus: ['style', 'camera'] })).toMatchObject({ status: 'ok' })
    expect(h.calls.at(-1)).toMatchObject({ op: 'reference_use', focus: ['style', 'camera'] })
    const clips = h.tool('set_ref_media_use')
    expect(clips.personOnly).toBe(true)
    await clips.execute(h.context, { on: true })
    expect(h.calls.at(-1)).toMatchObject({ op: 'reference_use', allowMediaReference: true })
    // Everything written from the reference waits while it is being rewritten.
    for (const name of ['write_script', 'set_style', 'extract_assets', 'write_storyboard', 'compile_shots']) expect(h.tool(name).reads).toContain('reference')
  })

  test('the facts carry the reference summary, its cast and what changed', () => {
    const overview = { ...baseOverview(), reference: { id: 'reference_1', name: 'ad.mp4', status: 'ready' as const, version: 2, method: 'frames' as const, durationSeconds: 31.5, shotCount: 12, aspect: '9:16', unread: 2,
      focus: ['camera' as const], cast: [{ id: 'c1', name: '女主', type: 'character', use: 'replace' as const, asset: 'char_lead' }], allowMediaReference: false } }
    const facts = renderProductionFacts(overview)
    expect(facts.text).toContain('reference video: Reference "ad.mp4" (reference_1) · ready · 12 shots · 31.5s · 9:16 · read by stills of each shot · 2 shots unread · followed in: camera')
    expect(facts.text).toContain('c1 character "女主" replace → char_lead')
    expect(facts.artifacts[0]).toMatchObject({ kind: 'reference', exists: true, count: '12', attention: true })
    const before = renderProductionFacts({ ...overview, reference: { ...overview.reference, focus: [] } }).fingerprint
    expect(facts.describeChange(before)).toContain('- reference: reference_1:ready:v2:camera')
  })
})

describe('editing an asset image from pictures', () => {
  test('B16 planning an edit only records its candidate, including the chosen replacement policy', async () => {
    const h = createHarness()
    const tool = h.tool('edit_asset_image')
    expect(tool.sideEffect).toBe('draft')
    const args = { target: 'var_char-1-base', replace: true, pictures: [{ from: 'attachment', ref: 'm1:0', role: 'base' }, { from: 'current', role: 'reference', note: 'the face' }], request: 'put her in the can label' }
    expect(await tool.execute(h.context, args)).toMatchObject({ status: 'started', job: { targets: [{ kind: JOB_KINDS.chain, refId: 'run_1' }] } })
    // The picture the person attached goes to the chain by its media object; only the explicit replace choice changes the primary.
    expect(h.calls[0]).toMatchObject({ op: 'invoke', chain: 'assets_revise', intent: { kind: 'edit_image', target: 'var_char-1-base', replace: true,
      sources: [{ kind: 'media', ref: 'media_can', role: 'base' }, { kind: 'current', role: 'reference', note: 'the face' }] } })
    h.setOutcome({ status: 'succeeded', text: 'planned', plan: { planId: 'plan_edit', items: 1, blocked: 0, failed: 0 } })
    const planned = await tool.complete!(h.context, args, { targets: [{ kind: JOB_KINDS.chain, refId: 'run_1', status: 'succeeded' }] })
    expect(planned).toMatchObject({ status: 'succeeded', data: { stage: 'planned', imagePlanId: 'plan_edit', target: args.target, replace: true } })
    expect(planned.continueWith).toBeUndefined()
    expect(h.calls.map(call => call.op)).toEqual(['invoke'])
    // Rendered: read as any reference image, with the person's kept image named as a candidate.
    h.setBindings([{ ref: 'var_char-1-base', asset: 'Lin', state: 'Base', status: 'done' }])
    const rendered = await tool.complete!(h.context, args, { targets: [{ kind: JOB_KINDS.chain, refId: 'run_1', status: 'succeeded' }, { kind: JOB_KINDS.run, refId: 'r1', status: 'succeeded' }] })
    expect(rendered).toMatchObject({ status: 'succeeded' })
    expect(rendered.summary).toContain('1 were attached')
  })

  test('references alone wait as a candidate; a second base or a non-image is refused', async () => {
    const h = createHarness()
    const tool = h.tool('edit_asset_image')
    await tool.execute(h.context, { target: 'char-1', pictures: [{ from: 'asset_image', ref: 'var_char-1-rain', role: 'reference' }], request: '' })
    expect(h.calls[0]).toMatchObject({ intent: { kind: 'edit_image', replace: false } })
    expect(await tool.execute(h.context, { target: 'char-1', pictures: [{ from: 'current', role: 'base' }, { from: 'attachment', ref: 'm1:0', role: 'base' }], request: '' }))
      .toMatchObject({ status: 'error' })
    expect(await tool.execute(h.context, { target: 'char-1', pictures: [{ from: 'attachment', ref: 'm1:1', role: 'base' }], request: '' }))
      .toMatchObject({ status: 'error', summary: '"ad.mp4" is not an image.' })
  })

  test('kept images are reported as candidates, not as something to render again', async () => {
    const h = createHarness()
    h.setBindings([{ ref: 'var_char-1-base', asset: 'Lin', state: 'Base', status: 'skipped', reason: 'manual_selection' }])
    const result = await h.tool('generate_asset_images').complete!(h.context, { request: '' }, { targets: [{ kind: JOB_KINDS.run, refId: 'r1', status: 'succeeded' }] })
    expect(result.summary).toContain('wait as candidates')
    expect(result.summary).not.toContain('renders them for the current asset')
  })

  test('the state names candidates and the person\'s own image; adopting is the person\'s', () => {
    const overview = baseOverview()
    overview.assets[0]!.states[0] = { ...overview.assets[0]!.states[0]!, supplied: true, candidates: 2 }
    const facts = renderProductionFacts(overview)
    expect(facts.text).toContain("main image is the person's own, 2 rendered images waiting for the person to adopt")
    const before = renderProductionFacts(baseOverview()).fingerprint
    expect(facts.describeChange(before)).toContain('- images waiting for the person to adopt: var_char-1-base 2')
    overview.assets[0]!.states[1] = { ...overview.assets[0]!.states[1]!, chosen: true }
    expect(renderProductionFacts(overview).text).toContain('var_char-1-rain "Rain" no image, main image chosen by the person')
    const h = createHarness()
    expect(h.tool('adopt_asset_image')).toMatchObject({ personOnly: true, direct: true })
    expect(h.tool('edit_asset_image').checkpoint).toBeUndefined()
    expect(h.tool('generate_asset_images')).toMatchObject({ direct: true, checkpoint: 'assets', keyCheckpoint: true })
  })

  test('writing tools carry the files the call is about', async () => {
    const h = createHarness()
    await h.tool('revise_assets').execute(h.context, { request: 'use this face', attachments: ['m1:0'] })
    expect(h.calls[0]).toMatchObject({ op: 'invoke', attachments: [{ mediaObjectId: 'media_can', name: 'can.png', kind: 'image' }] })
    expect(await h.tool('write_storyboard').execute(h.context, { request: '', attachments: ['nope'] })).toMatchObject({ status: 'error' })
  })
})

describe('image jobs end once their images reached their asset states', () => {
  test('a failed group with successful images reports partial results and identifies the failed state', async () => {
    const h = createHarness()
    h.setBindings([
      ...Array.from({ length: 6 }, (_, index) => ({ id: String(index), ref: `state_${index}`, asset: 'Cast', state: String(index), status: 'done' })),
      { id: '6', ref: 'state_missing', asset: 'Cast', state: 'Missing', status: 'skipped', reason: 'generation_failed' },
    ])
    const result = await h.tool('generate_asset_images').complete!(h.context, {}, { targets: [{ kind: JOB_KINDS.run, refId: 'group', status: 'failed' }] })
    expect(result).toMatchObject({ status: 'partial', data: { notAttached: [{ ref: 'state_missing', reason: 'generation_failed' }] } })
    expect((result.data as { images: Array<{ stage: string }> }).images.at(-1)?.stage).toBe('generation')
  })

  test('terminal sync failure and a missing sibling receipt never recommend a paid retry', async () => {
    const h = createHarness()
    h.setBindings([{ runId: 'one', ref: 'v1', asset: 'Cast', state: 'Base', status: 'skipped', reason: 'sync_failed' }])
    const result = await h.tool('generate_asset_images').complete!(h.context, {}, {
      targets: ['one', 'two'].map(refId => ({ kind: JOB_KINDS.run, refId, status: 'succeeded' as const })),
    })
    expect(result).toMatchObject({ status: 'partial', data: { code: 'ASSET_IMAGE_RESULTS_PARTIAL', missingRunIds: ['two'],
      recovery: 'inspect_history', images: [{ recovery: 'retry_sync_or_adopt' }] } })
    expect(result.summary).toContain('Do not render again')
  })

  test('an attachment read failure never becomes a successful render result', async () => {
    const h = createHarness()
    h.ports.canvas.imageBindings = async () => { throw new Error('database unavailable') }
    const result = await h.tool('generate_asset_images').complete!(h.context, {}, { targets: [{ kind: JOB_KINDS.run, refId: 'group', status: 'succeeded' }] })
    expect(result).toMatchObject({ status: 'partial', data: { code: 'ASSET_IMAGE_RESULTS_UNAVAILABLE', stage: 'attachment_lookup' } })
  })

  test('busy image nodes are reported as rendering, and a refused batch is never reported as already complete', async () => {
    const h = createHarness(), tool = h.tool('generate_asset_images')
    h.ports.canvas.runAssetImages = async () => ({ runIds: [], deferred: 1, deferredNodeIds: ['busy'] })
    expect(await tool.execute(h.context, {})).toMatchObject({ status: 'ok', data: { stage: 'rendering', deferredNodeIds: ['busy'] } })
    h.ports.canvas.runAssetImages = async () => ({ runIds: [], deferred: 0, refused: [{ target: 'n1', reason: 'unavailable' }] })
    expect(await tool.execute(h.context, {})).toMatchObject({ status: 'error' })
  })

  test('an image still being attached keeps the job running on that attachment, then the result names where it stands', async () => {
    const h = createHarness()
    const tool = h.tool('generate_asset_images')
    h.setBindings([{ id: '527', ref: 'var_char-1-base', asset: 'Lin', state: 'Base', status: 'retry', reason: 'storage_failed' }])
    const first = await tool.complete!(h.context, { request: '' }, { targets: [{ kind: JOB_KINDS.run, refId: 'r1', status: 'succeeded' }] })
    expect(first).toMatchObject({ status: 'succeeded', continueWith: { targets: [{ kind: JOB_KINDS.imageSync, refId: '527' }] } })
    // Attached in the meantime: the job ends with what happened.
    h.setBindings([{ id: '527', ref: 'var_char-1-base', asset: 'Lin', state: 'Base', status: 'done', reason: 'replaced' }])
    const done = await tool.complete!(h.context, { request: '' }, { targets: [{ kind: JOB_KINDS.run, refId: 'r1', status: 'succeeded' }, { kind: JOB_KINDS.imageSync, refId: '527', status: 'succeeded' }] })
    expect(done.status).toBe('succeeded')
    expect(done.continueWith).toBeUndefined()
    expect(done.summary).toContain('1 were attached')
    // Still not there when the wait ran out: the job ends and says so, without waiting again.
    h.setBindings([{ id: '527', ref: 'var_char-1-base', asset: 'Lin', state: 'Base', status: 'retry', reason: 'storage_failed' }])
    const late = await tool.complete!(h.context, { request: '' }, { targets: [{ kind: JOB_KINDS.run, refId: 'r1', status: 'succeeded' }, { kind: JOB_KINDS.imageSync, refId: '527', status: 'failed' }] })
    expect(late.status).toBe('partial')
    expect(late.continueWith).toBeUndefined()
    expect(late.summary).toContain('attaching failed and is being retried')
    expect(late.summary).toContain('stays on the canvas')
  })

  test('B15 an old edit job can still wait for bindings without starting another render', async () => {
    const h = createHarness()
    const tool = h.tool('edit_asset_image')
    const args = { target: 'var_char-1-base', replace: true, pictures: [{ from: 'current', role: 'base' }], request: 'brighter' }
    h.setOutcome({ status: 'succeeded', text: 'planned', plan: { planId: 'plan_edit', items: 1, blocked: 0, failed: 0 } })
    const chain = { kind: JOB_KINDS.chain, refId: 'run_1', status: 'succeeded' as const }
    expect((await tool.complete!(h.context, args, { targets: [chain] })).continueWith).toBeUndefined()
    h.setBindings([{ id: '9', ref: 'var_char-1-base', asset: 'Lin', state: 'Base', status: 'ready' }])
    const run = { kind: JOB_KINDS.run, refId: 'r1', status: 'succeeded' as const }
    expect(await tool.complete!(h.context, args, { targets: [chain, run] })).toMatchObject({ continueWith: { targets: [{ kind: JOB_KINDS.imageSync, refId: '9' }] } })
    h.setBindings([{ id: '9', ref: 'var_char-1-base', asset: 'Lin', state: 'Base', status: 'done', reason: 'replaced' }])
    const done = await tool.complete!(h.context, args, { targets: [chain, run, { kind: JOB_KINDS.imageSync, refId: '9', status: 'succeeded' }] })
    expect(done).toMatchObject({ status: 'succeeded' })
    expect(done.continueWith).toBeUndefined()
  })

  test('the pack can tell whether an attachment ended', async () => {
    const h = createHarness()
    expect(Object.keys(h.pack.probes)).toContain(JOB_KINDS.imageSync)
  })
})

describe('how the storyboard is divided', () => {
  test('the state says how many shots hold a single composition and how the total meets the target', () => {
    const shots = Array.from({ length: 22 }, (_unused, index) => ({ id: `sh_${index}`, index: index + 1, title: `Shot ${index + 1}`, seconds: 4, status: 'not_compiled' as const }))
    const overview: WorkspaceOverview = { ...baseOverview(), targetSeconds: 60, storyboard: { id: 'doc_b', version: 3, updatedAt: '2026-01-03T00:00:00.000Z', singleComposition: 22 }, shots }
    const text = renderProductionFacts(overview).text
    expect(text).toContain('22 of 22 shots hold a single composition, 4s per shot on average')
    expect(text).toContain('28s longer than the target')
    // On target and divided into units: nothing to say.
    const fine = renderProductionFacts({ ...overview, targetSeconds: 88, storyboard: { id: 'doc_b', version: 3, updatedAt: '2026-01-03T00:00:00.000Z' } }).text
    expect(fine).not.toContain('single composition')
    expect(fine).not.toContain('than the target')
  })
})

describe('re-dividing the storyboard', () => {
  test('write_storyboard declares a re-division only when asked; rewriting chosen shots never does', async () => {
    const h = createHarness()
    const tool = h.tool('write_storyboard')
    await tool.execute(h.context, { request: '一个镜头13-15秒，在镜头里面切镜', redivide: true })
    await tool.execute(h.context, { request: '' })
    await tool.execute(h.context, { request: '', shots: ['sh_a'] })
    expect(h.calls.filter(call => call.op === 'invoke').map(call => call.intent)).toEqual([
      { kind: 'generate', redivide: true }, { kind: 'generate' }, { kind: 'revise', targetIds: ['sh_a'] },
    ])
  })
})

describe('design 34: the session reaches every chain, delivery facts reach the person', () => {
  test('every writing call carries the person\'s words and the brief with whose each fact is', async () => {
    const h = createHarness()
    const context: ToolContext = { ...h.context, locale: 'zh-Hans', personWords: async () => '女主是美国人\n场景可以自己造，只要求风格',
      brief: async () => ({ items: [
        { label: '女主', value: '美国人', from: 'person', quote: '女主是美国人' },
        { label: '原片人物', value: '东亚面孔', from: 'reference' },
        { label: '时长', value: '约 60 秒', from: 'agent' },
      ], assumptions: ['竖屏'] }) as never }
    await h.tool('write_script').execute(context, { mode: 'revise', request: '压缩时长' })
    await h.tool('extract_assets').execute(context, { request: '' })
    for (const call of h.calls.filter(entry => entry.op === 'invoke')) {
      const caller = call.context as { personWords: string; brief: string }
      expect(caller.personWords).toBe('女主是美国人\n场景可以自己造，只要求风格')
      expect(caller.brief).toContain('- 女主: 美国人 — 出处：人（原话「女主是美国人」）')
      expect(caller.brief).toContain('- 原片人物: 东亚面孔 — 出处：参考片所见')
      expect(caller.brief).toContain('- 时长: 约 60 秒 — 出处：Agent 的理解')
      expect(caller.brief).toContain('- Agent 的假设: 竖屏')
    }
    // A session with nothing said and no brief adds nothing.
    await h.tool('extract_assets').execute(h.context, { request: '' })
    expect(h.calls.at(-1)).not.toHaveProperty('context')
  })

  test('delivery distinguishes accepted versions, delivered observations and dedicated review rounds', async () => {
    const { pack, ports } = createHarness()
    const session = { sessionId: 's', accountId: 'a', userId: 'u', locale: 'en' as const }
    const metrics = (extra: Record<string, number>) => ({ reviewRoundCount: 0, ...extra }) as never
    expect(await pack.completionNotes!(workspace, session, metrics({}))).toContain('Shot observation coverage is unknown.')
    ports.editing = { receivedMedia: async () => ['media_a'] } as unknown as NonNullable<ProductionPorts['editing']>
    const confirmed = await pack.completionNotes!(workspace, { ...session, locale: 'zh-Hans' }, metrics({}), key => key === 'shots')
    expect(confirmed).toEqual(['用户已确认当前版本的镜头视频。', 'Agent 已收到当前 1/1 个镜头视频的观察结果 (#1)。',
      '观察记录只覆盖实际查看的素材和区间，无法据此确认全片声音与对白。', '本次任务的专项审核为 0 轮。'])
    expect(await pack.completionNotes!(workspace, session, metrics({ reviewRoundCount: 1 }))).toContain('Dedicated review rounds for this objective — 1.')
    expect(await pack.completionNotes!(workspace, session, metrics({ reviewStopped: 1 }))).toContain('Dedicated review rounds for this objective — 0. The user ended review.')
    expect(await pack.completionNotes!(undefined, session, metrics({}))).toEqual([])
  })

  test('the guidance tells the script from the shooting, and the person\'s words from the reference', () => {
    const { pack } = createHarness()
    expect(pack.domainNote('en')).toContain('The storyboard describes shots with stable ids.')
    expect(pack.domainNote('en')).toContain('The person\'s request defines the scope of resemblance, replacements and omissions.')
    expect(pack.domainNote('zh-Hans')).toContain('沿用、替换与舍弃的范围由用户的委托决定')
    expect(pack.domainNote('zh-Hans')).toContain('绑定到资产状态的用户图片是用户提供的视觉依据')
  })
})

test('standalone pickup keeps a stable target and honors cancellation at admission',async()=>{
 const view=baseOverview()
 view.shots[0]!.node='source'
 const {ports,context}=createHarness(view)
 let confirmed=false, admitted=0
 ports.pickupOpen=async()=>confirmed
 ports.canvas.prepareRuns=async()=>{throw Error('must not render the template')}
 ports.canvas.preparePickup=async(_session,_workspace,input)=>({
  terms:{key:input.id,semanticHash:'new-shot',selection:{},automatic:false,label:'pickup',dependsOn:[],charges:[]},
  accept:async()=>{admitted++;return {kind:'workflow_run',refId:'run'}}
 })
 const plan=shotExecution(ports),args={shots:['sh_a'],pickupId:'room:event:123',pickupPrompt:'Insert shot'}
 await expect(plan.prepare(context,args)).rejects.toThrow()
 confirmed=true
 const quote=await plan.prepare(context,args)
 const rebuilt=await plan.prepare({...context,idempotencyKey:'approve'},args,quote.targets.map(t=>t.terms))
 expect(rebuilt.targets[0]!.terms).toEqual(quote.targets[0]!.terms)
 expect(rebuilt.targets[0]!.terms.key.startsWith('pickup_')).toBe(true)
 const accept=rebuilt.targets[0]!.accept!
 confirmed=false
 await expect(accept({} as never,'cancelled')).rejects.toThrow()
 expect(admitted).toBe(0)
 confirmed=true
 await accept({} as never,'admitted')
 expect(admitted).toBe(1)
 expect(view.shots).toHaveLength(3)
})
