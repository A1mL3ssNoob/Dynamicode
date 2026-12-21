import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const hubUrl = process.env.VITE_HUB_URL || 'http://127.0.0.1:5173';
const hubWsUrl = hubUrl.replace(/^http/, 'ws');

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5175,
    strictPort: false,
    proxy: {
      '/api': {
        target: hubUrl,
        changeOrigin: true,
      },
      '/ws': {
        target: hubWsUrl,
        ws: true,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    target: 'es2022',
  },
});
