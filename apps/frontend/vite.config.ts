import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        // Long-lived vendor chunks so app deploys do not invalidate library caches.
        // Same layout as the previous manualChunks function. Every module whose
        // path contains "react" goes to vendor-react; that includes react-dom,
        // react-router and lucide-react.
        codeSplitting: {
          groups: [
            {
              name(id) {
                if (!id.includes('node_modules')) return null;
                if (id.includes('react')) return 'vendor-react';
                if (id.includes('canvas-confetti')) return 'vendor-confetti';
                return 'vendor-libs';
              },
            },
          ],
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
