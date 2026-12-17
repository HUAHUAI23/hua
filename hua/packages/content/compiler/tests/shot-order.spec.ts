/** Graph validation uses the same ordering rules as storyboard parsing. */
import { ShotIdSchema } from '@hua/contracts'
import { expect, it } from 'vitest'
import { planOrderError } from '../src/shot-order.ts'
import { loadCompilerFixtureDataset } from './fixtures/loader.ts'

for (const fixture of loadCompilerFixtureDataset('references.fixtures.json').cases) {
  for (const sample of fixture.graphValidationCases ?? []) {
    it(sample.id, () => {
      const shots = sample.shots.map(({ shotId, ordinal, continuesFromShotId }) => ({
        ordinal, shotId: ShotIdSchema.parse(shotId),
        ...(continuesFromShotId && { continuesFromShotId: ShotIdSchema.parse(continuesFromShotId) }),
      }))
      expect(planOrderError(shots)).toEqual({
        ok: false, code: sample.expectedErrorCode, offendingShotIds: sample.expectedOffendingShotIds,
      })
    })
  }
}

it('checks display numbers separately from document order', () => {
  const a = { shotId: ShotIdSchema.parse('sh_a'), ordinal: 4 }
  const b = { shotId: ShotIdSchema.parse('sh_b'), ordinal: 2, continuesFromShotId: a.shotId }
  expect(planOrderError([])).toEqual({ ok: false, code: 'empty_plan', offendingShotIds: [] })
  expect(planOrderError([a, b])).toBeUndefined()
  expect(planOrderError([b, a])).toEqual({ ok: false, code: 'forward_predecessor', offendingShotIds: [b.shotId, a.shotId] })
  expect(planOrderError([a, { ...b, ordinal: a.ordinal }])).toEqual({
    ok: false, code: 'duplicate_shot_number', offendingShotIds: [a.shotId, b.shotId],
  })
})
