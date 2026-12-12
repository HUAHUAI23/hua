import { createEnv } from '@t3-oss/env-core'
import { randomUUID } from 'node:crypto'
import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import { z } from 'zod'
import { i18nHmr } from './vite/i18n-hmr'
import { releaseVersion } from './vite/release-version'

export default defineConfig(({ mode, command }) => {
  const version = command === 'build' ? randomUUID() : 'development'
  const env = createEnv({
    server: {
      MINA_API_PORT: z.coerce.number().int().positive().default(3001),
      MINA_WEB_PORT: z.coerce.number().int().positive().default(3000),
    },
    runtimeEnv: loadEnv(mode, process.cwd(), ''),
    emptyStringAsUndefined: true,
  })
  const apiPort = String(env.MINA_API_PORT)
  const webPort = env.MINA_WEB_PORT

  return {
    define: { __MINA_WEB_VERSION__: JSON.stringify(version) },
    build: { sourcemap: false },
    // The worker-only import is invisible to the initial HTML dependency crawl.
    // Discovering it on the first graph layout otherwise reloads the whole page.
    optimizeDeps: { include: ['elkjs/lib/elk-api.js'] },
    plugins: [
      releaseVersion(version),
      i18nHmr(),
      tanstackRouter({
        generatedRouteTree: './src/routeTree.gen.ts',
        routesDirectory: './src/routes',
        target: 'react',
      }),
      react(),
      tailwindcss(),
    ],
    server: {
      host: '0.0.0.0',
      port: webPort,
      strictPort: true,
      fs: {
        allow: [searchForWorkspaceRoot(process.cwd())],
      },
      proxy: {
        '/api': {
          target: `http://localhost:${apiPort}`,
          changeOrigin: true,
          ws: true,
        },
      },
    },
  }
})
