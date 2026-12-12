import { describe, expect, test } from 'bun:test'
import { ReferenceBreakdownSchema, referenceFilmedSeconds, referenceFollowDigest, referenceShotsOf, referenceSpeechState, renderReferenceBrief, type EpisodeReference } from '@mina/contracts/modules/reference-video'
import { shotCompileStaleness } from '@mina/contracts/modules/series/shot-compile-inputs'

const breakdown = ReferenceBreakdownSchema.parse({
  overview: { durationSeconds: 12, aspect: '9:16', shotCount: 2, averageShotSeconds: 6, pacing: 'fast cuts', structure: [{ label: 'Hook', start: 0, end: 6, purpose: 'grab' }], tone: 'warm' },
  style: { look: 'film grain', palette: 'teal and orange', lighting: '', lens: '', motion: '', editing: 'hard cuts', typography: '', avoid: '' },
  shots: [
    { index: 1, start: 0, end: 6, framing: 'close-up', angle: 'eye level', camera: 'slow push in', action: '', content: 'a cup on a table', castIds: ['c1'], transition: 'opening', onScreenText: '', speech: 'Morning.', sound: '', method: 'video' },
    { index: 2, start: 6, end: 12, framing: 'wide', angle: '', camera: 'static', action: '', content: 'the woman leaves', castIds: ['c2'], transition: 'hard cut', onScreenText: '', speech: '', sound: '', method: 'none' },
  ],
  cast: [{ id: 'c1', type: 'prop', name: 'Brand cup', description: 'red cup', shots: [1] }, { id: 'c2', type: 'character', name: 'Woman', description: 'in red', shots: [2] }],
  narrative: { logline: 'A quiet morning', beats: [], hook: 'the cup', callToAction: '' },
  limitations: ['camera inferred'],
})
const reference = (focus: EpisodeReference['focus'], castMapping: EpisodeReference['castMapping'] = []) => ({ breakdown, focus, castMapping, sourceName: 'ad.mp4' })

describe('reference brief', () => {
  test('every layer is written whatever is followed; the followed layers are named', () => {
    const style = renderReferenceBrief(reference(['style']), 'en')
    expect(style).toContain("The person chose for the new video to follow the reference's style.")
    expect(style).toContain('teal and orange')
    // A choice says what matters; it never hides the other facts.
    expect(style).toContain('A quiet morning')
    expect(style).toContain('  - Camera: slow push in')
    const camera = renderReferenceBrief(reference(['camera']), 'en')
    expect(camera).toContain('- R1 0s–6s (6s)\n  - Framing and angle: close-up, eye level\n  - Camera: slow push in')
    expect(camera).toContain('  - Picture: a cup on a table')
    expect(camera).toContain('[not analysed]')
    expect(renderReferenceBrief(reference([]), 'en')).toContain('has not chosen which layers')
  })

  test('a shot carries every observation: action, faces and bodies, crowd, eyelines, lens, light and sound', () => {
    const observed = ReferenceBreakdownSchema.parse({ ...breakdown, shots: [{ ...breakdown.shots[0]!, action: 'he walks toward the lens', performance: 'brows rise, lips part at 1s',
      crowd: 'miners laugh behind him', gaze: 'just left of the lens; her point of view', lens: 'long lens, background in patches of colour', light: 'overcast; face brighter than background',
      position: 'camera low among the miners', sound: 'gravel under boots' }] })
    const text = renderReferenceBrief({ breakdown: observed, focus: ['camera'], castMapping: [], sourceName: 'x.mp4' }, 'en')
    for (const line of ['  - Action: he walks toward the lens', '  - Faces and bodies: brows rise, lips part at 1s', '  - Crowd: miners laugh behind him',
      '  - Eyelines and relation to other shots: just left of the lens; her point of view', '  - Lens and focus: long lens, background in patches of colour',
      '  - Light: overcast; face brighter than background', '  - Camera position and frame edges: camera low among the miners', '  - Sound: gravel under boots']) expect(text).toContain(line)
    // A long observation is never cut.
    const long = 'x'.repeat(5_000)
    expect(renderReferenceBrief({ breakdown: { ...observed, shots: [{ ...observed.shots[0]!, performance: long }] }, focus: [], castMapping: [], sourceName: 'x.mp4' }, 'en')).toContain(long)
  })

  test('continuous pieces, holds and edit graphics are marked; graphics are never made and their words are only story facts; the medium is stated', () => {
    const marked = ReferenceBreakdownSchema.parse({
      ...breakdown,
      overview: { ...breakdown.overview, medium: 'game engine footage' },
      shots: [
        { ...breakdown.shots[0]!, speech: 'Morning.', speechSource: 'subtitle' },
        { ...breakdown.shots[1]!, method: 'frames', continuous: true },
        { index: 3, start: 12, end: 20, framing: '', angle: '', camera: 'static', action: '', content: 'four portraits', castIds: [], transition: '', onScreenText: '1899', speech: '', sound: '', method: 'frames', hold: true, layer: 'graphic' },
      ],
      overlays: [{ id: 'G1', kind: 'comparison panel', start: 12, end: 20, description: 'four portraits over the road', text: '1899 / 2020s', shots: [3] }],
    })
    const text = renderReferenceBrief({ breakdown: marked, focus: ['narrative', 'camera'], castMapping: [{ castId: 'G1', use: 'keep' }], sourceName: 'clip.mp4' }, 'en')
    expect(text).toContain('Medium of the reference: game engine footage')
    expect(text).toContain('R2 6s–12s (6s) [continues the shot before; read from stills; movement is inferred]')
    expect(text).toContain('[picture stands still; graphic added in the edit, not made in the new video; read from stills; movement is inferred]')
    expect(text).toContain('Words (from subtitles): Morning.')
    // The words graphics showed are facts of the story; no graphic is offered to be kept or made.
    expect(text).toContain('the new video shows no words on screen')
    expect(text).toContain('- R3 comparison panel: 「1899 / 2020s」 — four portraits over the road')
    expect(text).not.toContain('keep as a still')
    // Every layer is shown, so the graphics' words are there with the camera alone too.
    expect(renderReferenceBrief({ breakdown: marked, focus: ['camera'], castMapping: [], sourceName: 'clip.mp4' }, 'en')).toContain('1899 / 2020s')
    // The reference's type is a fact of how it looked, marked as making no words in the new video.
    const styled = renderReferenceBrief({ breakdown: { ...marked, style: { ...marked.style, typography: 'bold white captions' } }, focus: ['style'], castMapping: [], sourceName: 'clip.mp4' }, 'en')
    expect(styled).toContain('Type on screen (for understanding the reference only; the new video shows no words on screen): bold white captions')
  })

  test('a subject keeps one name across its looks, and each shot names the look it has', () => {
    const looks = ReferenceBreakdownSchema.parse({
      ...breakdown,
      shots: [
        { ...breakdown.shots[0]!, castIds: ['c2'], castStates: [{ castId: 'c2', stateId: 'S1' }] },
        { ...breakdown.shots[1]!, method: 'video', castIds: ['c2'], castStates: [{ castId: 'c2', stateId: 'S2' }] },
      ],
      cast: [{ id: 'c2', type: 'character', name: 'Speaker', description: 'short black hair, round glasses', shots: [1, 2],
        states: [{ id: 'S1', label: 'indoor, black tee', description: 'black tee, clip-on mic', shots: [1] }, { id: 'S2', label: 'outdoor, grey jacket', description: 'grey jacket', shots: [2] }] }],
    })
    const text = renderReferenceBrief({ breakdown: looks, focus: ['cast', 'camera'], castMapping: [], sourceName: 'talk.mp4' }, 'en')
    expect(text).toContain('- Speaker (character): kept; short black hair, round glasses')
    expect(text).toContain('  - state indoor, black tee (R1): black tee, clip-on mic')
    expect(text).toContain('  - state outdoor, grey jacket (R2): grey jacket')
    expect(text).toContain('  - Who and what: Speaker·outdoor, grey jacket\n  - Picture: the woman leaves')
    // Replaced, the look still says which state of the new asset the shot needs.
    const replaced = renderReferenceBrief({ breakdown: looks, focus: ['cast', 'camera'], castMapping: [{ castId: 'c2', use: 'replace', asset: '@char_host' }], sourceName: 'talk.mp4' }, 'en')
    expect(replaced).toContain("  - Who and what: @char_host · indoor, black tee (in place of the reference's Speaker)")
    // An analysis made before states reads with no state lines.
    expect(renderReferenceBrief(reference(['cast']), 'en')).not.toContain('state ')
  })

  test('the filmed length leaves out graphics, and missing words are told apart from silence', () => {
    const graphic = ReferenceBreakdownSchema.parse({ ...breakdown, shots: [...breakdown.shots, { ...breakdown.shots[1]!, index: 3, start: 12, end: 15, layer: 'graphic' }] })
    expect(referenceFilmedSeconds(graphic)).toBe(12)
    expect(referenceFilmedSeconds({ ...graphic, shots: [] })).toBe(12)
    expect(referenceSpeechState({ ...breakdown, shots: breakdown.shots.map(shot => ({ ...shot, speechSource: 'audio' as const })) }, { hasAudio: true, durationSeconds: 12 })).toBe('heard')
    const mute = { ...breakdown, shots: breakdown.shots.map(shot => ({ ...shot, speech: '' })) }
    expect(referenceSpeechState(mute, { hasAudio: true, durationSeconds: 12, silence: [{ start: 0, end: 2 }] })).toBe('missing')
    expect(referenceSpeechState(mute, { hasAudio: true, durationSeconds: 12, silence: [{ start: 0, end: 11 }] })).toBe('none')
    expect(referenceSpeechState(mute, { hasAudio: false, durationSeconds: 12 })).toBe('none')
    expect(referenceSpeechState({ ...mute, shots: [{ ...mute.shots[0]!, speech: 'Hi', speechSource: 'subtitle' }] }, { hasAudio: true, durationSeconds: 12 })).toBe('subtitles')
    expect(referenceSpeechState({ ...mute, transcript: [{ start: 0, end: 1, text: 'Hi' }] })).toBe('heard')
  })

  test('the cast is kept, replaced or dropped as the person said; what was replaced or dropped still shows as it was', () => {
    const text = renderReferenceBrief(reference(['cast', 'narrative'], [{ castId: 'c1', use: 'replace', asset: '@prop_my-can' }, { castId: 'c2', use: 'drop' }]), 'zh-Hans')
    expect(text).toContain('- Brand cup (prop): 新片替换为 @prop_my-can；参考片原貌：red cup')
    expect(text).toContain('- Woman (character): 新片删去；参考片原貌：in red\n')
    const shots = renderReferenceBrief(reference(['cast', 'camera'], [{ castId: 'c1', use: 'replace', asset: '@prop_my-can' }]), 'zh-Hans')
    expect(shots).toContain('  - 出场: @prop_my-can（替换参考片的Brand cup）\n  - 画面内容: a cup on a table')
  })

  test('a storyboard shot names the reference shots it follows', () => {
    expect(referenceShotsOf('参考镜头: R3–R5\n画面……')).toEqual([3, 4, 5])
    expect(referenceShotsOf('Reference shots: R2, R7\nA cut.')).toEqual([2, 7])
    expect(referenceShotsOf('参考镜头：R4\n')).toEqual([4])
    expect(referenceShotsOf('no line here')).toEqual([])
  })
  test('a compiled shot is out of date when what it follows in the reference changes, and only then', () => {
    const ready = { id: 'ref', status: 'ready' as const, focus: ['camera' as const], allowMediaReference: false, breakdown }
    const recorded = { shot: 'x', refs: [], referenceVideo: referenceFollowDigest(ready, [1]) }
    expect(recorded.referenceVideo).toBeDefined()
    expect(referenceFollowDigest(ready, [])).toBeUndefined()
    // The compiler reads the reference shot whatever is followed, so the marker exists without a choice too.
    expect(referenceFollowDigest({ ...ready, focus: [] }, [1])).toBeDefined()
    expect(shotCompileStaleness(recorded, { referenceVideo: referenceFollowDigest(ready, [1]) })).toEqual([])
    // Shot 2 changed; shot 1, which this shot follows, did not.
    const edited = { ...breakdown, shots: breakdown.shots.map(shot => shot.index === 2 ? { ...shot, camera: 'crane up' } : shot) }
    expect(shotCompileStaleness(recorded, { referenceVideo: referenceFollowDigest({ ...ready, breakdown: edited }, [1]) })).toEqual([])
    const moved = { ...breakdown, shots: breakdown.shots.map(shot => shot.index === 1 ? { ...shot, camera: 'whip pan' } : shot) }
    expect(shotCompileStaleness(recorded, { referenceVideo: referenceFollowDigest({ ...ready, breakdown: moved }, [1]) })).toEqual(['reference_video_changed'])
    expect(shotCompileStaleness(recorded, { referenceVideo: referenceFollowDigest({ ...ready, allowMediaReference: true }, [1]) })).toEqual(['reference_video_changed'])
    // What the shot shows and how it moves are read by the compiler too: a changed action is a change.
    const acted = { ...breakdown, shots: breakdown.shots.map(shot => shot.index === 1 ? { ...shot, action: 'she turns back' } : shot) }
    expect(shotCompileStaleness(recorded, { referenceVideo: referenceFollowDigest({ ...ready, breakdown: acted }, [1]) })).toEqual(['reference_video_changed'])
    // A caller that does not pass it does not judge it.
    expect(shotCompileStaleness(recorded, {})).toEqual([])
  })
})
