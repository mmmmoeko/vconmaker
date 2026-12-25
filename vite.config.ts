import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // 相対パスでビルドしておくと、どんな静的ホスティングのサブディレクトリに置いても動く
  base: './',
  server: { port: 5183 },
})
