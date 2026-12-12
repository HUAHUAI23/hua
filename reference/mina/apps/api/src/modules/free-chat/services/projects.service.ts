import { FREE_CHAT_LIMITS, type FreeChatProject } from '@mina/contracts/modules/free-chat'

import type { FreeChatRepository } from '../free-chat.repository'
import { limitReached, projectNotFound } from '../free-chat-errors'
import type { FreeChatNotifier } from './notifier'
import { projectView } from './views'

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

/**
 * Projects (docs/design/free-chat/01 §8): named folders of conversations. A project holds nothing
 * else — no prompts, no outputs of its own — so filing a conversation in or out changes no context.
 */
export class FreeChatProjectsService {
  constructor(private readonly repository: FreeChatRepository, private readonly notifier: FreeChatNotifier) {}

  async list(accountId: string): Promise<FreeChatProject[]> {
    return (await this.repository.listProjects(accountId)).map(projectView)
  }

  async get(accountId: string, projectId: string): Promise<FreeChatProject> {
    const project = await this.repository.findProject(accountId, projectId)
    if (!project) throw projectNotFound()
    return projectView(project)
  }

  async create(accountId: string, name: string): Promise<FreeChatProject> {
    if (await this.repository.countProjects(accountId) >= FREE_CHAT_LIMITS.projectsPerAccount) throw limitReached('projects', FREE_CHAT_LIMITS.projectsPerAccount)
    const project = await this.repository.createProject({ id: createId('free_chat_project'), accountId, name })
    this.notifier.projects(accountId)
    return projectView(project)
  }

  async rename(accountId: string, projectId: string, name: string): Promise<FreeChatProject> {
    if (!await this.repository.renameProject(accountId, projectId, name)) throw projectNotFound()
    this.notifier.projects(accountId)
    return this.get(accountId, projectId)
  }

  async remove(accountId: string, projectId: string): Promise<void> {
    if (!await this.repository.deleteProject(accountId, projectId)) throw projectNotFound()
    this.notifier.projects(accountId)
  }

  /** A project the conversation may be filed in; it must be the account's own. */
  async assertOwned(accountId: string, projectId: string): Promise<void> {
    if (!await this.repository.findProject(accountId, projectId)) throw projectNotFound()
  }
}
