/** 浏览器只持有工作台视图，通过 Playwright 绑定访问测试 Host。 */
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { PlaybooksWorkspace } from '../../../packages/client/ui-playbooks/src/client/PlaybooksWorkspace.tsx'
import { createPlaybooksQueryClient } from '../../../packages/client/ui-playbooks/src/client/queries.ts'
import { zh as docs } from '../../../packages/client/ui-documents/src/client/locales.ts'
import { zh } from '../../../packages/client/ui-playbooks/src/client/locales.ts'

const actions = {
  ensureWritingSession: async id => ({ sessionId: 'writing-' + id }),
  retainSession: sessionId => ({
    sessionId, ready: Promise.resolve({ sessionId }), release() {},
    binding: { session: { projections: { faceOf: () => ({ subscribe: () => () => {}, getSnapshot: () => null }) } } },
  }),
  async *watchChain(_, id) { yield await window.snapshot(id) },
  onNavigate(listener) { listener(window.target) },
}
for (const name of ['listCanvases', 'listScripts', 'readScript', 'readChainOutcome', 'readDraft', 'draftHistory',
  'draftStaleness', 'estimate', 'run', 'reconcile', 'decide', 'handoff']) {
  actions[name] = window[name]
}
createRoot(document.querySelector('main')).render(createElement(PlaybooksWorkspace, {
  actions, queryClient: createPlaybooksQueryClient(), t: key => zh[key], documentCopy: key => docs[key],
}))
