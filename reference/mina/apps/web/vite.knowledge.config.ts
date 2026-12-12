import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// The browser fixture has its own router and dependency graph. Sharing the
// application's optimizer cache can reload a page halfway through an assertion.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  cacheDir: 'node_modules/.vite-knowledge',
  optimizeDeps: { entries: ['src/test-harnesses/knowledge/index.html'], include: ['elkjs/lib/elk-api.js'], holdUntilCrawlEnd: true },
  server: {
    host: '127.0.0.1', port: 3135, strictPort: true, watch: null,
    fs: { allow: [searchForWorkspaceRoot(process.cwd())] },
    proxy: { '/api': { target: 'http://127.0.0.1:3136', changeOrigin: true } },
  },
})
