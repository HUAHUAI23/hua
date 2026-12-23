/**
 * Test profile only. The product Host does not mount the script workbench service, so this plugin
 * mounts the real `PlaybooksController` and SQLite-backed runner. Step writing is not part of the
 * episode-stage case, therefore the workbench chain dispatcher rejects every call.
 */
import { PlaybooksController, apply as applyStorage, createPlaybookRunner } from '../packages/content/playbooks/lib/index.js'
import { TYPERT } from '../packages/content/playbooks/lib/typert.host.js'

export const inject = ['huaDb', 'documents', 'chains', 'typert']

function rejectWriting() {
  throw new Error('The episode-stage profile does not run writing steps')
}

export function apply(ctx) {
  applyStorage(ctx)
  const service = createPlaybookRunner({
    ctx,
    database: ctx.huaDb,
    documents: ctx.documents,
    chains: ctx.chains,
    playbookChains: { run: rejectWriting, apply: rejectWriting },
    canAccess: () => true,
    approved: () => false,
    origin: () => ({ author: 'person' }),
  })
  ctx.provide('playbooks', service)
  ctx.effect(() => ctx.typert.register(TYPERT), 'e2e playbook remote types')
  new PlaybooksController(ctx, { service })
}

const outline = 'outline'
const beat = 'beat'

/**
 * Publish a one-stage method, then create a two-episode script and the storyboard of its first episode.
 * @param ctx - Host context with `playbooks`, `documents` and `canvas`.
 * @param canvasId - Canvas whose scope owns the script and the storyboard.
 * @returns IDs used by the scripted model and the assertions.
 */
export function prepareEpisode(ctx, canvasId) {
  const { projectId } = ctx.canvas.list().find(canvas => canvas.id === canvasId)
  const scope = projectId ? { kind: 'project', id: projectId } : { kind: 'canvas', id: canvasId }
  const documents = ctx.get('documents')
  const playbooks = ctx.get('playbooks')
  const method = playbooks.publish(scope, {
    name: '逐集推进', formatVersion: 1, language: 'zh-Hans', delivery: { stageId: outline, stepId: beat },
    stages: [{
      id: outline, title: '分集大纲', episodic: { batchSize: 1, resumeStep: beat, continuity: 0 },
      steps: [{ id: beat, title: '大纲', instruction: '提炼本集大纲', scope: 'episode', context: [{ kind: 'source' }] }],
    }],
  })
  const source = documents.create(scope, {
    title: '雨夜灯塔原文', kind: 'text', author: 'person', content: '第一集林岚抵达雾港接下密信；第二集渡船失联。',
  })
  const script = playbooks.create(scope, {
    title: '雨夜灯塔', methodId: method.id, source: { documentId: source.id, version: 1 },
    episodes: [{ episode: 1, title: '雾港密信' }, { episode: 2, title: '渡船失联' }],
  })
  const storyboard = documents.create(scope, {
    title: '第 1 集分镜', kind: 'storyboard', author: 'person', content: [
      '#shot 1 [sh_dock] - 雨夜渡口', 'duration: 5s', '---', '林岚提灯走上木栈桥，雨丝斜落。',
      '#shot 2 [sh_note] - 接过密信', 'duration: 5s', '---', '船夫递出油纸信封，灯光映在水面。',
    ].join('\n'),
  })
  return { canvasId, scriptId: script.id, storyboardId: storyboard.id }
}
