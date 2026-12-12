import type { Project } from '@mina/contracts/modules/projects'

import { createProject, getProject } from '../../projects/api/projects.client'
import { createStoryDocument } from './story-documents.client'

/**
 * A series is born with an empty read-only master marker. It classifies
 * the project as a studio project; editable content starts in a batch.
 */
export const createSeriesProject = async (input: { assistantModel?: string | undefined; name: string }): Promise<Project> => {
  const project = await createProject({ name: input.name, workflowIds: [], ...(input.assistantModel ? { assistantModel: input.assistantModel } : {}) })
  await createStoryDocument({
    content: '',
    docType: 'master_script',
    format: 'screenplay',
    scope: { id: project.item.id, type: 'project' },
    title: input.name,
  })
  return project.item
}

const HANDOFF_KEY = 'mina.series-studio.script-production'
const PROJECT_NAME_MAX = 120

const readHandoffs = (): Record<string, string> => {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(HANDOFF_KEY) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      : {}
  } catch {
    return {}
  }
}

const rememberHandoff = (scriptId: string, projectId: string): void => {
  try {
    const entries = Object.entries({ ...readHandoffs(), [scriptId]: projectId }).slice(-200)
    window.localStorage.setItem(HANDOFF_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // Without storage a later delivery opens a new production; nothing else depends on this.
  }
}

/**
 * The production a finished script is delivered into: the one this browser opened for it before,
 * while it still exists, otherwise a new one named after the script. Delivering again (more
 * episodes, a later revision) therefore continues the same production instead of piling up copies.
 */
export const productionForScript = async (script: { id: string; title: string }): Promise<string> => {
  const remembered = readHandoffs()[script.id]
  if (remembered) {
    try {
      return (await getProject(remembered)).item.id
    } catch {
      // Deleted or no longer reachable: deliver into a fresh production.
    }
  }
  const project = await createSeriesProject({ name: script.title.trim().slice(0, PROJECT_NAME_MAX) || script.id })
  rememberHandoff(script.id, project.id)
  return project.id
}
