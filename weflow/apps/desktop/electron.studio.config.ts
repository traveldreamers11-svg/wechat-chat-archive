import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Independent export client, with no private Engine imports. Keep WeFlow's build intact.
const entry = (file: string) => resolve(__dirname, 'src', file)
export default defineConfig({
  main: {
    build: { outDir: 'out-studio/main', rollupOptions: { input: { studio: entry('main/studio.ts') } } }
  },
  preload: {
    build: { outDir: 'out-studio/preload', externalizeDeps: false,
      rollupOptions: { input: { studio: entry('preload/studio.ts') } } }
  },
  renderer: {
    root: entry('renderer'), publicDir: false,
    plugins: [react({})],
    resolve: { dedupe: ['react', 'react-dom'] },
    build: { outDir: resolve(__dirname, 'out-studio/renderer'), emptyOutDir: true,
      rollupOptions: { input: { studio: entry('renderer/studio.html') } } }
  }
})
