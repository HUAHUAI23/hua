import { expect, test } from 'bun:test'

declare const Bun: { file(path: URL): { text(): Promise<string> } }

test('episode rows keep navigation and destructive deletion as separate accessible actions', async () => {
  const source = await Bun.file(new URL('./EpisodeTimeline.tsx', import.meta.url)).text()
  expect(source).toContain('series_studio_episode_delete_action')
  expect(source).toContain('<AlertDialogAction')
  expect(source).toContain('variant="destructive"')
  expect(source).toContain('onDeleteEpisode(pendingDelete.id)')
  expect(source).toContain('<Trash2 aria-hidden="true" />')
  expect(source).toContain('type="button"')
})

test('studio wires the existing episode delete mutation and exposes its pending id', async () => {
  const source = await Bun.file(new URL('../StudioPage.tsx', import.meta.url)).text()
  expect(source).toContain('episodeMutations.remove.variables')
  expect(source).toContain('onDeleteEpisode={(episodeId) => episodeMutations.remove.mutateAsync(episodeId)}')
})
