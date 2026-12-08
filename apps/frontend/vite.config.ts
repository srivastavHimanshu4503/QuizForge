import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('react') || id.includes('react-dom') || id.includes('react-router-dom')) {
              return 'vendor-react';
            }
            if (id.includes('lucide-react')) {
              return 'vendor-icons';
            }
            if (id.includes('canvas-confetti')) {
              return 'vendor-confetti';
            }
            return 'vendor-libs';
          }
        },
      },
    },
    chunkSizeWarningLimit: 600,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        // Overridable so browser tests can target an isolated backend instance.
        target: process.env.API_PROXY_TARGET || 'http://localhost:4000',
        changeOrigin: true,
        // Forward WebSocket upgrades for Arena and Study Room realtime channels,
        // matching the production Nginx gateway.
        ws: true,
      },
    },
  },
});
