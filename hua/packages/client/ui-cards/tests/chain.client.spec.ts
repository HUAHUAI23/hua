import { expect, it } from 'vitest'
import { newCanvasId } from '@hua/ids'
import { readChain } from '../src/client/chain.ts'

it('restores a recorded summary only for the matching tool and version', () => {
  const meta = {
    schema: 'hua.chain.read.v1', version: 1, runId: newCanvasId(), chain: 'shots_compile', status: 'succeeded',
    stage: 'running', application: 'direct', progress: { completed: 3, total: 3 }, attempt: 1,
    blockedShotIds: ['s02'], receiptCount: 0, diagnosticCount: 1, usage: { currency: 'CNY', amount: 2 },
  }
  expect(readChain('chain_read', JSON.parse(JSON.stringify(meta)))).toEqual(meta)
  expect(readChain('compile_shots', meta)).toEqual(meta)
  expect(readChain('extract_assets', meta)).toBeNull()
  const candidates = { ...meta, chain: 'assets_extract' }
  expect(readChain('extract_assets', candidates)).toEqual(candidates)
  expect(readChain('chain_run', meta)).toBeNull()
  expect(readChain('chain_read', { ...meta, version: 2 })).toBeNull()
  expect(readChain('chain_read', { ...meta, blockedShotIds: [{}] })).toBeNull()
})
