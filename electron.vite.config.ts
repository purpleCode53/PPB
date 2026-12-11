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
  preload: {
    resolve: { alias: shared },
    build: {
      // Sandboxed preloads can't load other files, so each entry must be one standalone bundle
      // (no shared chunk between index and tab).
      isolatedEntries: true,
      rollupOptions: {
        input: {
          // UI window API (window.browser).
          index: resolve(__dirname, 'src/preload/index.ts'),
          // Web pages in tabs: login-form handling only, nothing exposed to the page.
          tab: resolve(__dirname, 'src/preload/tab.ts')
        }
      }
    }
  },
  renderer: {
    resolve: { alias: shared },
    plugins: [react()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          newtab: resolve(__dirname, 'src/renderer/newtab.html'),
          incognito: resolve(__dirname, 'src/renderer/incognito.html')
        }
      }
    }
  }
})
