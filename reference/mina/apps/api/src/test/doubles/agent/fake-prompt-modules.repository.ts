import type { AgentPromptPackage } from '@mina/contracts/modules/agent/prompt-package'
import type { AgentPromptModule } from '@mina/contracts/modules/agent/prompt-module'

import type {
  CreatePromptPackageRecordInput,
  CreatePromptPackageWithModulesRecordInput,
  PromptModulesRepository,
  ReplacePromptModulesRecordInput,
  UpdatePromptPackageRecordInput,
} from '../../../modules/agent/repositories/prompt-modules.repository'
import { clone } from '../shared/clone'

export class FakePromptModulesRepository implements PromptModulesRepository {
  readonly #modules = new Map<string, AgentPromptModule>()
  readonly #packages = new Map<string, AgentPromptPackage>()

  async deactivatePackage(input: { accountId: string; packageId: string; timestamp: string }) {
    const item = await this.findPackage(input)
    if (item) this.#packages.set(item.id, { ...item, isActive: false, updatedAt: input.timestamp })
  }

  async activatePackage(input: { accountId: string; packageId: string; timestamp: string }): Promise<AgentPromptPackage | undefined> {
    const item = this.#packages.get(input.packageId)
    if (!item || item.accountId !== input.accountId) {
      return undefined
    }
    for (const current of this.#packages.values()) {
      if (current.accountId === input.accountId) {
        this.#packages.set(current.id, { ...current, isActive: false, updatedAt: input.timestamp })
      }
    }
    const activated = { ...item, isActive: true, updatedAt: input.timestamp, moduleCount: this.moduleCount(input.accountId, input.packageId) }
    this.#packages.set(input.packageId, activated)
    return clone(activated)
  }

  async createPackage(input: CreatePromptPackageRecordInput): Promise<AgentPromptPackage> {
    if (input.isActive) {
      for (const item of this.#packages.values()) {
        if (item.accountId === input.accountId) {
          this.#packages.set(item.id, { ...item, isActive: false, updatedAt: input.timestamp })
        }
      }
    }
    const item: AgentPromptPackage = {
      accountId: input.accountId,
      createdAt: input.timestamp,
      description: input.description,
      id: input.id,
      isActive: input.isActive,
      isSystem: input.isSystem ?? false,
      moduleCount: 0,
      name: input.name,
      updatedAt: input.timestamp,
    }
    this.#packages.set(item.id, item)
    return clone(item)
  }

  async createActivePackageIfMissing(input: CreatePromptPackageRecordInput): Promise<AgentPromptPackage> {
    const active = [...this.#packages.values()].find((current) => current.accountId === input.accountId && current.isActive)
    if (active) {
      return clone({ ...active, moduleCount: this.moduleCount(input.accountId, active.id) })
    }
    return this.createPackage({ ...input, isActive: true })
  }

  async createPackageWithModules(input: CreatePromptPackageWithModulesRecordInput): Promise<AgentPromptPackage> {
    const item = await this.createPackage(input)
    for (const scope of input.modules) {
      await this.replaceModules({
        accountId: input.accountId,
        chainKey: scope.chainKey,
        items: scope.items,
        locale: scope.locale,
        packageId: input.id,
        timestamp: input.timestamp,
      })
    }
    return this.findPackage({ accountId: input.accountId, packageId: item.id }) as Promise<AgentPromptPackage>
  }

  async deletePackage(input: { accountId: string; packageId: string; timestamp: string }): Promise<boolean> {
    const item = this.#packages.get(input.packageId)
    if (!item || item.accountId !== input.accountId) {
      return false
    }
    this.#packages.delete(input.packageId)
    for (const module of [...this.#modules.values()]) {
      if (module.accountId === input.accountId && module.packageId === input.packageId) {
        this.#modules.delete(module.id)
      }
    }
    return true
  }

  async findActivePackage(accountId: string): Promise<AgentPromptPackage | undefined> {
    const item = [...this.#packages.values()].find((current) => current.accountId === accountId && current.isActive)
    return item ? clone({ ...item, moduleCount: this.moduleCount(accountId, item.id) }) : undefined
  }

  async findPackage(input: { accountId: string; packageId: string }): Promise<AgentPromptPackage | undefined> {
    const item = this.#packages.get(input.packageId)
    return item && item.accountId === input.accountId
      ? clone({ ...item, moduleCount: this.moduleCount(input.accountId, input.packageId) })
      : undefined
  }

  async listModules(
    input: { accountId: string; chainKey: AgentPromptModule['chainKey']; locale: ReplacePromptModulesRecordInput['locale']; packageId: string },
  ): Promise<AgentPromptModule[]> {
    return [...this.#modules.values()]
      .filter((item) =>
        item.accountId === input.accountId &&
        item.packageId === input.packageId &&
        item.chainKey === input.chainKey &&
        item.locale === input.locale)
      .sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id))
      .map(clone)
  }

  async listModulesForPackage(input: { accountId: string; packageId: string }): Promise<AgentPromptModule[]> {
    return [...this.#modules.values()]
      .filter((item) => item.accountId === input.accountId && item.packageId === input.packageId)
      .sort((left, right) =>
        left.chainKey.localeCompare(right.chainKey) ||
        left.locale.localeCompare(right.locale) ||
        left.sortOrder - right.sortOrder ||
        left.id.localeCompare(right.id))
      .map(clone)
  }

  async listPackages(accountId: string): Promise<AgentPromptPackage[]> {
    return [...this.#packages.values()]
      .filter((item) => item.accountId === accountId)
      .map((item) => ({ ...item, moduleCount: this.moduleCount(accountId, item.id) }))
      .sort((left, right) => Number(right.isActive) - Number(left.isActive) || right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id))
      .map(clone)
  }

  async replaceModules(input: ReplacePromptModulesRecordInput): Promise<AgentPromptModule[]> {
    for (const module of [...this.#modules.values()]) {
      if (
        module.accountId === input.accountId &&
        module.packageId === input.packageId &&
        module.chainKey === input.chainKey &&
        module.locale === input.locale
      ) {
        this.#modules.delete(module.id)
      }
    }
    input.items.forEach((item, index) => {
      const id = item.id ?? `prompt_module_${crypto.randomUUID()}`
      this.#modules.set(id, {
        accountId: input.accountId,
        chainKey: input.chainKey,
        content: item.content,
        createdAt: input.timestamp,
        id,
        isEnabled: item.isEnabled,
        locale: input.locale,
        name: item.name,
        packageId: input.packageId,
        sortOrder: index,
        updatedAt: input.timestamp,
      })
    })
    return this.listModules({
      accountId: input.accountId,
      chainKey: input.chainKey,
      locale: input.locale,
      packageId: input.packageId,
    })
  }

  async updatePackage(input: UpdatePromptPackageRecordInput): Promise<AgentPromptPackage | undefined> {
    const item = this.#packages.get(input.packageId)
    if (!item || item.accountId !== input.accountId) {
      return undefined
    }
    const updated = {
      ...item,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      moduleCount: this.moduleCount(input.accountId, input.packageId),
      updatedAt: input.timestamp,
    }
    this.#packages.set(input.packageId, updated)
    return clone(updated)
  }

  private moduleCount(accountId: string, packageId: string): number {
    return [...this.#modules.values()].filter((item) => item.accountId === accountId && item.packageId === packageId).length
  }
}
