/** Story asset service definitions for Host consumers. */
export * from './contract.ts'
export { apply, inject, name, STORY_ASSET_MIGRATIONS } from './migrations.ts'
export { createFakeStoryAssets } from './fake.ts'
export { createStoryAssets } from './store.ts'
