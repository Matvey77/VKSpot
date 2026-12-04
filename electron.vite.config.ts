import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: {
      externalizeDeps: false,
      minify: 'esbuild',
      target: 'node24',
      license: { fileName: 'THIRD-PARTY-LICENSES.md' },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: 'src/preload/index.ts', 'vk-page': 'src/preload/vk-page.ts' },
      },
      externalizeDeps: false,
      minify: 'esbuild',
      target: 'node24',
    },
  },
  renderer: {
    plugins: [react()],
    server: { host: '127.0.0.1' },
    build: {
      minify: 'esbuild',
      target: 'chrome134',
      license: { fileName: 'THIRD-PARTY-LICENSES.md' },
    },
  },
})
