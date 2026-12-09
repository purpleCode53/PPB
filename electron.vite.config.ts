import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const shared = { '@shared': resolve(__dirname, 'src/shared') }

export default defineConfig({
  main: {
    resolve: { alias: shared },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // Stdio proxy that hides unsafe Playwright MCP tools; run as its own process.
          'mcp-filter': resolve(__dirname, 'src/main/automation/mcpFilter.ts')
        }
      }
    }
  },
  preload: { resolve: { alias: shared } },
  renderer: {
    resolve: { alias: shared },
    plugins: [react()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          newtab: resolve(__dirname, 'src/renderer/newtab.html')
        }
      }
    }
  }
})
