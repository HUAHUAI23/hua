import type { Plugin } from 'vite'

/** Shipped beside index.html, with the same version embedded in the JavaScript. */
export const releaseVersion = (version: string): Plugin => ({
  name: 'mina-release-version',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version }) })
  },
})
