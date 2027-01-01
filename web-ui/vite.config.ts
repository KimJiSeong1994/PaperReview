/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      'plotly.js/dist/plotly': 'plotly.js-basic-dist-min',
    },
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
  build: {
    manifest: 'series-manifest.json',
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Keep the JSX and interop helpers out of optional feature chunks.
          // An implicit JSX dependency otherwise preloads Markdown on every route.
          if (id.includes('commonjsHelpers.js')) return 'vendor-react'
          const dependency = id.split('/node_modules/').pop()
          if (!dependency || dependency === id) return
          if (/^(react|react-dom|scheduler|react-router|react-router-dom)\//.test(dependency)) return 'vendor-react'
          if (/^(react-pdf|pdfjs-dist)\//.test(dependency)) return 'vendor-pdf'
          if (/^(sigma|@react-sigma|graphology)\//.test(dependency)) return 'vendor-sigma'
          if (/^(rehype-katex|remark-math|katex)\//.test(dependency) && !dependency.endsWith('.css')) return 'vendor-math'
          if (/^(react-markdown|remark-gfm)\//.test(dependency)) return 'vendor-markdown'
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    css: true,
    // Vitest's 5s default is sized for unit tests. Several suites here render
    // a whole page and drive it through search → enrichment → poster, which
    // costs seconds per test and blew the default intermittently — the same
    // file failed 1 to 10 tests run to run with no code change, always as
    // "Test timed out", never as a wrong assertion.
    //
    // This buys headroom, not speed: the suites are still slow, and a real
    // hang still fails, just later.
    testTimeout: 20_000,
  },
})
