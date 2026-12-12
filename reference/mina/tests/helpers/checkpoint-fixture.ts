import type { Route } from '@playwright/test'
import { scriptCheckpointSummary, type ScriptCheckpointRecord } from '../../packages/contracts/src/modules/screenwriting/checkpoint.schemas'

/** Keep the mocked HTTP boundary on the same summary/detail protocol as the API. */
export async function fulfillCheckpointFixture(route: Route, records: readonly unknown[], headId: string | null = null) {
  const url = new URL(route.request().url())
  const checkpoints = records as ScriptCheckpointRecord[]
  const detailId = url.pathname.match(/\/checkpoints\/([^/]+)$/)?.[1]
  if (detailId) {
    const item = checkpoints.find(record => record.id === decodeURIComponent(detailId))
    return item ? route.fulfill({ json: { item } }) : route.fulfill({ status: 404, json: { error: { code: 'SCRIPT_CHECKPOINT_NOT_FOUND', message: 'Checkpoint not found.' } } })
  }
  const stage = url.pathname.match(/\/stages\/(\d+)\/checkpoints$/)?.[1]
  const stepRunId = url.searchParams.get('stepRunId'), documentId = url.searchParams.get('documentId')
  const search = url.searchParams.get('search')?.toLocaleLowerCase()
  const filtered = checkpoints.filter(item => (!stage || item.stage === Number(stage)) && (!stepRunId || item.stepRunId === stepRunId))
    .map(scriptCheckpointSummary).filter(item => (!documentId || item.results.some(result => result.id === documentId))
      && (!search || `${item.label?.stageTitle} ${item.label?.stepTitle} 第${item.cursorFrom}集 Episode ${item.cursorFrom}`.toLocaleLowerCase().includes(search)))
  const offset = Number(url.searchParams.get('cursor') ?? 0), limit = Number(url.searchParams.get('limit') ?? 50)
  return route.fulfill({ json: { headId, items: filtered.slice(offset, offset + limit),
    ...(offset + limit < filtered.length ? { nextCursor: String(offset + limit) } : {}) } })
}
