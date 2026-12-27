/** Child Host exits at one point of a two-slot cloud delivery, without closing the service or SQLite. */
import { join } from 'node:path'
import { cloudHost, input } from './cloud-host.ts'
import { reopen } from './fixture.ts'

const [, , path, home, endpoint, point] = process.argv
if (!path || !home || !endpoint || !point) throw new Error('Expected SQLite path, home, gateway endpoint and crash point')
const { store, open } = cloudHost(reopen(path, home), home,
  (operation, signal) => fetch(endpoint, { method: 'POST', body: JSON.stringify(operation), signal }))
store.importUrl = async (url, options) => {
  const slot = new URL(url).pathname.at(-1)
  if (point === `before slot ${slot}`) process.exit(0)
  const media = await store.importFile(join(home, `${slot}.png`), options)
  if (point === `after slot ${slot}`) process.exit(0)
  return media
}
process.exitCode = 1
open({ emit(_event, task) { if (task.status === 'succeeded') process.exit(0) } }).create(input)
