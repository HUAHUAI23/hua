/** Promise facade for the local package service. */
import type { PromptPacks } from '@hua/prompt-packs'
import type { PromptModulesSettingsActions } from '../src/client/PromptModulesSettingsSection.tsx'

/** @param packs - Local service.
 * @returns Asynchronous editor actions.
 */
export function remote(packs: PromptPacks): PromptModulesSettingsActions {
  return {
    catalog: async () => packs.catalog(),
    readPackage: async (...args) => packs.readPackage(...args),
    preview: async (...args) => packs.preview(...args),
    createPackage: async (...args) => packs.createPackage(...args),
    copyPackage: async (...args) => packs.copyPackage(...args),
    updatePackage: async (...args) => packs.updatePackage(...args),
    deletePackage: async (...args) => { packs.deletePackage(...args) },
    activatePackage: async (...args) => packs.activatePackage(...args),
    exportPackage: async (...args) => packs.exportPackage(...args),
    importPackage: async (...args) => packs.importPackage(...args),
    replaceModules: async (...args) => packs.replaceModules(...args),
  }
}
