/** 创作历史的分组和搜索，移植自 mina screenwriting/domain/history-presentation.ts。 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PlaybooksActions } from './queries.ts'
import type { ScriptHistory, ScriptView } from '@hua/playbooks/types'
import { episodeLabel, type TranslateFn } from './locales.ts'

/**
 * @param actions - 作品历史查询。
 * @param view - 当前作品修订。
 * @param t - 工作台词典。
 * @returns 同一修订的稿件目录和查询状态。
 */
export function useHistoryRows(actions: PlaybooksActions, view: ScriptView, t: TranslateFn) {
  const history = useQuery({
    queryKey: ['hua', 'playbooks', 'history', view.id, view.revision],
    queryFn: () => actions.readHistory(view.id),
  })
  const rows = useMemo(() => history.data?.revision === view.revision ? historyRows(history.data, view, t) : [], [history.data, view, t])
  return { history, rows }
}

const kinds = { amend: 'revisionPerson', adopt: 'revisionAgent', redo: 'redoStep', continue: 'continueHere' } as const

function normalize(text: string) {
  return text.replaceAll(/\s+/gu, '').toLocaleLowerCase()
}

/**
 * @param history - 按方法和分集展开的检查点目录。
 * @param view - 同一修订的阶段、步骤和分集名。
 * @param t - 工作台词典。
 * @returns 搜索用的文字和可定位的记录，重名步骤保留各自的位置。
 */
export function historyRows(history: ScriptHistory, view: ScriptView, t: TranslateFn) {
  const steps = new Map(view.method.stages.flatMap((stage, i) => stage.steps.map((step, j) => [
    step.id, { stage: `${i + 1}. ${stage.title}`, step: `${j + 1}. ${step.title}` },
  ] as const)))
  return history.groups.flatMap(({ position, documentId, records }) => {
    const { stage, step } = steps.get(position.stepId) ?? { stage: position.stageId, step: position.stepId }
    const episode = position.episode && view.episodes[position.episode - 1]
    const label = episode ? episodeLabel(t, episode) : ''
    const heading = [stage, label].filter(Boolean).join(' · ')
    const aliases = episode ? `第${episode.episode}集 Ep ${episode.episode} Episode ${episode.episode}` : ''
    const group = normalize(`${heading} ${step} ${aliases}`)
    return records.map(({ id, version, kind }, index) => {
      const caption = `v${version} · ${t(kinds[kind])}`
      return { position, documentId, id, version, heading, step, caption, multiple: records.length > 1, current: index === 0, search: group + normalize(caption) }
    })
  })
}

/**
 * @param rows - 全部记录。
 * @param search - 阶段、步骤、集号、集名或版本。
 * @returns 匹配全部关键词的记录。
 */
export function filterHistory(rows: ReturnType<typeof historyRows>, search: string) {
  const words = search.trim().toLocaleLowerCase()
    .replace(/第\s*(\d+)\s*集/gu, '第$1集')
    .replace(/\b(ep|episode)\s+(\d+)/gu, '$1$2')
    .split(/\s+/u)
  return rows.filter(row => words.every(word => row.search.includes(word)))
}
