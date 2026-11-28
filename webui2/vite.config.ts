import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '0.0.0.0',
    proxy: {
      // 工作区、文件与 AI 接口（含 WebSocket 监听）统一走 webserver（NestJS，开发端口 8787）
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  resolve: {
    alias: {
      // ESM 配置里没有 __dirname，用 import.meta.url 换算绝对路径
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    }
  }
})
