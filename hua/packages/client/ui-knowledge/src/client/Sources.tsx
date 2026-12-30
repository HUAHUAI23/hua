/** 回答下的依据与原文预览。引文来自会话，前后段落来自核对过的同版资料。 */
import { Fragment, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { PropsRuntime, PropsLocale, InjectFace } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { KnowledgeLibrary, KnowledgePassage } from '@hua/knowledge/types'
import { Button, CloseButton, KnowledgeCover } from '@hua/ui-kit/client'
import type { Selection } from './LibraryHome.tsx'
import { passageDefinition, surroundingParagraphs } from './passages.ts'
import { errorCode, type KnowledgeActions } from './types.ts'
import { useHandler } from './useHandler.ts'
import { ROOT, titleOf } from './text.ts'
import css from './conversation.module.css'

interface Source {
  readonly library?: KnowledgeLibrary
  readonly passages: readonly [KnowledgePassage, ...KnowledgePassage[]]
}

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    'hua-knowledge-source': { readonly knowledgeSource: Source }
  }
}

type Face = {
  actions: KnowledgeActions
  navigate: (target: Selection) => void
  show: (source: Source) => boolean
}

type Copy = PropsLocale<'huaKnowledge'>

function Preview({ source, actions, navigate, t, close }: Copy & Face & { source: Source; close?: () => void }) {
  const first = source.passages[0]
  const [preview, setPreview] = useState<{
    source: Source
    status: 'revisedSource' | 'missingSource' | 'unavailableSource' | 'current'
    paragraphs?: readonly ReturnType<typeof surroundingParagraphs>[]
  }>()
  const current = preview?.source === source ? preview : undefined
  const status = current?.status
  useEffect(() => {
    let active = true
    const { libraryId, path } = first
    void actions.read({ libraryId }, path).then(file => {
      if (active) setPreview({
        source,
        status: source.passages.every(item => item.version === file.version) ? 'current' : 'revisedSource',
        paragraphs: source.passages.map(item => surroundingParagraphs(file, item)),
      })
    }, (error: unknown) => {
      if (active) setPreview({ source, status: errorCode(error) === 'knowledge/missing' ? 'missingSource' : 'unavailableSource' })
    })
    return () => { active = false }
  }, [actions, first, source])
  const { library } = source
  const open = useHandler(() => {
    if (!library) return
    close?.()
    navigate(status === 'missingSource' ? { library } : { library, path: first.path })
  })
  return <section className={css.source} aria-label={t('original')} data-testid="knowledge-source">
    <header><h2>{titleOf(first.path)}</h2>{close && <CloseButton label={t('kitClose')} onClick={close}/>}</header>
    <small>{library?.name ?? t('deletedBook')} · {first.path}</small>
    {status && status !== 'current' && <p role="status">{t(status)}</p>}
    {source.passages.map((item, index) => {
      const adjacent = current?.paragraphs?.[index]
      return <Fragment key={JSON.stringify([item.version, item.start, item.end])}>
        {adjacent?.before && <p>{adjacent.before}</p>}
        <blockquote>{item.text}</blockquote>
        {adjacent?.after && <p>{adjacent.after}</p>}
      </Fragment>
    })}
    {library && status && status !== 'unavailableSource' && <Button onClick={open}>{t('openLibrary')}</Button>}
  </section>
}

function Tab(props: PropsRuntime<'sidebar.right.pane.tab'> & Copy & InjectFace<Face>) {
  const params = props.useTabInfo().tab.navigation.params
  if (!params || !('knowledgeSource' in params)) return null
  return <Preview {...props} source={params.knowledgeSource}/>
}

function Sources(props: PropsRuntime<'conversation.chat.turnTail'> & Copy & InjectFace<Face>) {
  const { turn, t, actions, show } = props
  const passages = turn.data.get('huaPassages')
  const [libraries, setLibraries] = useState<readonly KnowledgeLibrary[]>()
  const [selected, select] = useState<Source>()
  useEffect(() => {
    if (!passages) return
    let active = true
    void actions.libraries().then(items => { if (active) setLibraries(items) }, () => { if (active) setLibraries(undefined) })
    return () => { active = false }
  }, [actions, passages])
  useEffect(() => {
    if (!selected) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') select(undefined) }
    document.addEventListener('keydown', close)
    return () => { document.removeEventListener('keydown', close) }
  }, [selected])
  const dismiss = useHandler(() => { select(undefined) })
  if (!passages) return null
  const groups = new Map<string, [KnowledgePassage, ...KnowledgePassage[]]>()
  for (const item of passages) {
    const key = JSON.stringify([item.libraryId, item.path])
    const group = groups.get(key)
    if (!group) {
      groups.set(key, [item])
      continue
    }
    if (!group.some(other => other.start === item.start && other.end === item.end && other.version === item.version)) group.push(item)
  }
  return <div className={css.citations} data-testid="knowledge-citations">
    {t('consulted')}
    {[...groups].map(([key, items]) => {
      const first = items[0]
      const library = libraries?.find(book => book.id === first.libraryId)
      const source = { ...(library && { library }), passages: items }
      return <button type="button" key={key} title={first.path} onClick={() => { if (!show(source)) select(source) }}>
        {library && <KnowledgeCover cover={library.cover} width={18}/>}
        {library?.name ?? t(libraries ? 'deletedBook' : 'panel')} · {first.path.slice(ROOT.length + 1, first.path.lastIndexOf('/') + 1)}{titleOf(first.path)}
      </button>
    })}
    {selected && createPortal(<aside className={css.inspector}>
      <Preview {...props} source={selected} close={dismiss}/>
    </aside>, document.body)}
  </div>
}

/** @param ctx - 已挂载对话和侧边栏的客户端。 @param actions - 本地库读取入口。 @param navigate - 在知识库中定位资料。 */
export function registerSources(ctx: Context, actions: KnowledgeActions, navigate: Face['navigate']) {
  ctx.inject(['uiConversation', 'sidebarRight', 'sidebarRightTabs'], scope => {
    scope.uiConversation.events.register(passageDefinition)
    const key = '@hua/ui-knowledge/source'
    const face: Face = {
      actions, navigate,
      show(source) {
        if (scope.layout.panelInfo.getSnapshot().activePanelId !== null) return false
        const address = source.passages.map(item => [item.libraryId, item.path, item.version, item.start, item.end])
        scope.sidebarRight.openContent('hua-knowledge-source', { knowledgeSource: source }, { key: JSON.stringify(address) })
        return true
      },
    }
    scope.effect(() => scope.sidebarRightTabs.register({
      id: key, kind: 'hua-knowledge-source', priority: 'builtin', title: () => ctx.locale.bind('huaKnowledge')('original'),
    }), 'hua-knowledge: source')
    scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key, locale: 'huaKnowledge', inject: () => face,
    }, Tab))
    scope.slots.inject('conversation.chat.turnTail', () => scope.slots.register({
      name: 'conversation.chat.turnTail', id: key, locale: 'huaKnowledge', inject: () => face,
    }, Sources))
  })
}
