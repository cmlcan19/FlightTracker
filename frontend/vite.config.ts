import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/assistant': {
        target: 'http://127.0.0.1:43127',
        rewrite: path => path.replace(/^\/assistant/, ''),
      },
      '/api': {
        target: 'http://127.0.0.1:5050',
        changeOrigin: true,
      },
      '/hubs': {
        target: 'http://127.0.0.1:5050',
        changeOrigin: true,
        ws: true,
      },
    },
  },
})